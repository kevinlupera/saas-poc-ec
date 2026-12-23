import { agentAuth } from '@better-auth/agent-auth'
import { apiKey } from '@better-auth/api-key'
import { cimd } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { i18n, locales } from '@better-auth/i18n'
import { mcp } from '@better-auth/mcp'
import { authorizeAction, BUILT_IN_MODULES, makeModuleUseCases, ModuleDisabledError } from '@saas/core'
import { findFirstTenantId, findMemberRole, isTenantSuspended, makeModuleCatalog, markDynamicClient, revokePasswordResetTokens, type Db } from '@saas/db'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { admin, jwt, openAPI, organization, twoFactor } from 'better-auth/plugins'
import { agentPrincipal } from './adapters/agent-principal.ts'
import { registrationProblem, stripUnknownMetadata } from './adapters/client-registration.ts'
import type { EmailMessage, SendEmail } from './adapters/email.ts'
import {
  adminEndpointAllowed,
  enrolledUser,
  ownRoleChange,
  isStaffUser,
  isTrustedDeviceRecord,
  roleChangeTarget,
  staffSessionAllowed,
  twoFactorFlagWrite,
} from './adapters/platform-staff.ts'
import { consentTenant, tenantClaims } from './adapters/tenant-claim.ts'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc as platformAdminAc, defaultStatements as platformStatements } from 'better-auth/plugins/admin/access'
import { adminAc, defaultStatements, ownerAc } from 'better-auth/plugins/organization/access'

export interface AuthConfig {
  db: Db
  secret: string
  /** Public URL of the API, e.g. https://api.example.com */
  baseURL: string
  /** Browser origin(s) allowed to call the auth endpoints. */
  trustedOrigins: string[]
  /** Origin of the web app that hosts the /login and /consent pages. */
  webOrigin: string
  /** Canonical URL of the MCP resource (`<API origin>/mcp`, served by apps/api); the token audience. */
  mcpResource: string
  /** Delivers verification emails (Resend in production, Mailpit SMTP locally). */
  sendEmail: SendEmail
  /** Google sign-in; omitted = disabled. Server-only credentials. */
  google?: { clientId: string; clientSecret: string }
  /**
   * Open dynamic client registration (RFC 7591, no session) at `/oauth2/register`, so MCP clients
   * (MCP Inspector, Claude Code) register themselves. Off by default; `container.ts` turns it on
   * outside production (`NITRO_OAUTH_DCR_ENABLED`). Extra checks: `registrationProblem`.
   */
  dynamicClientRegistration?: boolean
  /**
   * Development: lift Better Auth's sign-in / sign-up / email limits (3 per 10-60 s per IP), which
   * local e2e runs from one IP exceed. Every other limit, `/oauth2/register` included, stays.
   */
  relaxedAuthRateLimits?: boolean
  /**
   * Header holding the client IP, for rate limits. Only trusted with a single value, so it must be one
   * the edge sets and overwrites (clients can send any header). `container.ts` requires it in production.
   */
  clientIpHeader: string
}

const RELAXED = { window: 10, max: 100 }
const RELAXED_RATE_LIMITS = Object.fromEntries(
  ['/sign-in/*', '/sign-up/*', '/change-password', '/change-email', '/request-password-reset', '/send-verification-email'].map((path) => [path, RELAXED]),
)

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Verification link pointing back to the web. Sign-in sends no callbackURL, and Better Auth then uses "/" on the API origin. */
export function verificationLink(url: string, webOrigin: string) {
  const link = new URL(url)
  const callback = link.searchParams.get('callbackURL')
  if (!callback || callback === '/') link.searchParams.set('callbackURL', new URL('/verificar-email', webOrigin).href)
  return link.href
}

export function verificationEmail(to: string, link: string) {
  return {
    to,
    subject: 'Verifica tu email en CitasSaaS',
    text: `Confirma tu email para activar tu cuenta de CitasSaaS:\n\n${link}\n\nSi no creaste esta cuenta, ignora este mensaje.`,
    html: `<p>Confirma tu email para activar tu cuenta de CitasSaaS.</p><p><a href="${escapeHtml(link)}">Verificar mi email</a></p><p>Si no creaste esta cuenta, ignora este mensaje.</p>`,
  }
}

/** Password reset (also how a Google-only account, staff included, creates its first password). */
export function resetPasswordEmail(to: string, link: string) {
  return {
    to,
    subject: 'Restablece tu contraseña de CitasSaaS',
    text: `Para crear una nueva contraseña de CitasSaaS, abre este enlace (vence en 1 hora):\n\n${link}\n\nSi no lo pediste, ignora este mensaje: tu contraseña no cambia.`,
    html: `<p>Para crear una nueva contraseña de CitasSaaS, abre este enlace (vence en 1 hora).</p><p><a href="${escapeHtml(link)}">Restablecer mi contraseña</a></p><p>Si no lo pediste, ignora este mensaje: tu contraseña no cambia.</p>`,
  }
}

/** Sent instead of a verification email when someone signs up with an address that already has an account. */
export function existingAccountEmail(to: string, webOrigin: string) {
  const link = `${webOrigin}/login`
  return {
    to,
    subject: 'Ya tienes una cuenta en CitasSaaS',
    text: `Alguien intentó crear una cuenta de CitasSaaS con este email, pero ya tienes una. Inicia sesión aquí:\n\n${link}\n\nSi no fuiste tú, ignora este mensaje.`,
    html: `<p>Alguien intentó crear una cuenta de CitasSaaS con este email, pero ya tienes una.</p><p><a href="${escapeHtml(link)}">Iniciar sesión</a></p><p>Si no fuiste tú, ignora este mensaje.</p>`,
  }
}

const API_KEY_ALL = ['create', 'read', 'update', 'delete'] as const
const ac = createAccessControl({ ...defaultStatements, apiKey: API_KEY_ALL })
// Roles from docs/historias-de-usuario-2.md NA-13. Fine-grained rules live in @saas/core.
// Only owner and admin manage the tenant's API keys.
const roles = {
  owner: ac.newRole({ ...ownerAc.statements, apiKey: API_KEY_ALL }),
  admin: ac.newRole({ ...adminAc.statements, apiKey: API_KEY_ALL }),
  recepcion: ac.newRole({ member: [], invitation: [] }),
  profesional: ac.newRole({ member: [], invitation: [] }),
}

export const API_KEY_CONFIG = 'org-keys'

// Platform staff (`user.role`, admin plugin). Names match PLATFORM_ROLES in @saas/core, where their
// platform rights live; here they only get Better Auth's own `/admin/*` rights.
// ponytail: superadmin cannot impersonate; add `impersonate` when support needs it.
const platformAc = createAccessControl(platformStatements)
const noAdminRights = platformAc.newRole({ user: [], session: [] })
const platformRoles = {
  user: noAdminRights,
  superadmin: platformAc.newRole({
    user: platformAdminAc.statements.user.filter((a) => a !== 'impersonate'),
    session: platformAdminAc.statements.session,
  }),
  soporte: noAdminRights,
  finanzas: noAdminRights,
}

/**
 * Dynamic registration: unknown metadata is dropped, then our extra checks run before Better Auth's
 * own (RFC 7591 error codes). The body is cleaned in place: Better Auth merges a hook's returned
 * context into the original, so returning a smaller body would not remove keys.
 */
function rejectInvalidRegistration(body: unknown) {
  stripUnknownMetadata(body)
  const problem = registrationProblem(body)
  if (problem) throw new APIError('BAD_REQUEST', { error: problem.error, error_description: problem.description })
}

/**
 * One structured line per registered client: metadata only, never a client secret. The IP comes from
 * the same header the rate limiter trusts (`clientIpHeader`), so the line matches what it keyed on.
 */
function logRegistration(returned: unknown, headers: Headers | undefined, ipHeader: string) {
  const client = returned as { client_id?: string; client_name?: string; redirect_uris?: string[] } | undefined
  if (!client?.client_id) return
  const ip = headers?.get(ipHeader)?.trim() || 'unknown'
  console.log(JSON.stringify({ level: 'info', msg: 'oauth client registered', clientId: client.client_id, clientName: client.client_name, redirectUris: client.redirect_uris, ip }))
}

export function createAuth(config: AuthConfig) {
  const modules = makeModuleUseCases(makeModuleCatalog(config.db))
  // Awaited: Lambda freezes once the response is sent, so a detached send can be lost.
  // A failed send is logged, not thrown, so the response never reveals whether mail went out.
  // Log the failure kind only: never the URL, token or recipient.
  const send = (message: EmailMessage) =>
    config.sendEmail(message).catch((error: unknown) => {
      console.error(JSON.stringify({ level: 'error', msg: 'email failed', subject: message.subject, error: error instanceof Error ? error.name : 'unknown' }))
    })
  return betterAuth({
    database: drizzleAdapter(config.db, { provider: 'pg' }),
    secret: config.secret,
    baseURL: config.baseURL,
    trustedOrigins: config.trustedOrigins,
    // Unverified accounts get no session: sign-up and sign-in send a verification email instead.
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      // Account enumeration: a new sign-up waits for its verification email, so a sign-up with an
      // existing address waits for one email too and both take the same time.
      onExistingUserSignUp: ({ user }) => send(existingAccountEmail(user.email, config.webOrigin)),
      // Unknown emails get the same answer and no mail (Better Auth). The link goes through the API, which
      // checks the token and redirects to the web page (`redirectTo`, a trusted origin) with it.
      // A reset also creates the password of an account that has none (Google only).
      sendResetPassword: ({ user, url }) => send(resetPasswordEmail(user.email, url)),
      // Someone who needed a reset may have lost control of the account: end every session.
      revokeSessionsOnPasswordReset: true,
      // And every other unused link (several resets, or owner invitations sent again, SA-05): only one sets it.
      onPasswordReset: ({ user }) =>
        revokePasswordResetTokens(config.db, user.id).catch((error: unknown) => {
          console.error(JSON.stringify({ level: 'error', msg: 'revoking password links failed', error: error instanceof Error ? error.name : 'unknown' }))
        }),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: ({ user, url }) => send(verificationEmail(user.email, verificationLink(url, config.webOrigin))),
    },
    socialProviders: config.google ? { google: config.google } : {},
    account: {
      // Security rule (Better Auth default, pinned): Google never links to an account whose email is unverified,
      // so whoever pre-registered an address cannot share the real owner's account. Verified accounts link.
      accountLinking: { requireLocalEmailVerified: true },
    },
    // Better Auth's limiter, on in every environment, with counters in Postgres (`rate_limit`):
    // in-memory counters would be per Lambda instance.
    rateLimit: { enabled: true, storage: 'database', customRules: config.relaxedAuthRateLimits ? RELAXED_RATE_LIMITS : undefined },
    advanced: { ipAddress: { ipAddressHeaders: [config.clientIpHeader] } },
    hooks: {
      // A hook's return value replaces the endpoint's response: these must resolve to undefined.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/oauth2/register') rejectInvalidRegistration(ctx.body)
        // A suspended business gets no new API key (SA-03), nor one whose plan lacks the `api-access` module
        // (SA-14): the same rules as POST /api/tenants/{id}/api-keys. Postgres refuses a suspended tenant's insert
        // anyway (`apikey_tenant_writable_check`); this answers 423 instead of a 500. Only for a member of that
        // business: anyone else gets Better Auth's own refusal, so neither is readable from outside.
        if (ctx.path === '/api-key/create') {
          // Coerced the way Better Auth's own body schema does (`z.coerce.string()`), so no other shape skips the checks.
          const rawOrganizationId = (ctx.body as { organizationId?: unknown } | undefined)?.organizationId
          const organizationId = rawOrganizationId === undefined || rawOrganizationId === null ? undefined : String(rawOrganizationId)
          const userId = typeof organizationId === 'string' ? (await getSessionFromCtx(ctx))?.user.id : undefined
          if (typeof organizationId === 'string' && userId && (await findMemberRole(config.db, userId, organizationId))) {
            if (await isTenantSuspended(config.db, organizationId)) {
              throw new APIError('LOCKED', { code: 'tenant_suspended', message: 'The business is suspended: its data is read-only' })
            }
            await modules.requireEnabled(organizationId, BUILT_IN_MODULES.apiAccess).catch((e: unknown) => {
              if (!(e instanceof ModuleDisabledError)) throw e
              throw new APIError('FORBIDDEN', { code: e.code, module: e.module, message: e.message })
            })
          }
        }
        if (!ctx.path.startsWith('/admin/')) return
        const user = (await getSessionFromCtx(ctx))?.user
        // Same answer for no session, non-staff and staff without 2FA.
        if (!adminEndpointAllowed(user)) throw new APIError('FORBIDDEN', { code: 'PLATFORM_STAFF_ONLY', message: 'Only platform staff with a verified second factor' })
        if (ownRoleChange(ctx.path, ctx.body, user?.id)) {
          throw new APIError('BAD_REQUEST', { code: 'CANNOT_CHANGE_OWN_ROLE', message: 'You cannot change your own role' })
        }
        if (twoFactorFlagWrite(ctx.path, ctx.body)) {
          throw new APIError('BAD_REQUEST', { code: 'TWO_FACTOR_FLAG_READ_ONLY', message: 'twoFactorEnabled can only change through two-factor enrollment' })
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // Staff never keep a trusted device (it would skip TOTP for 30 days); a role change also drops
        // the ones its user trusted before becoming staff. Relies on Better Auth's storage of trusted
        // devices (verification rows `trust-device-*` whose value is the user id, better-auth 1.7):
        // `e2e:admin` ("staff trusted device still asks for 2FA") fails if an upgrade changes it.
        const forgetTrustedDevices = (userId: string) =>
          ctx.context.adapter.deleteMany({
            model: 'verification',
            where: [
              { field: 'value', value: userId },
              { field: 'identifier', operator: 'starts_with', value: 'trust-device-' },
            ],
          })
        const target = roleChangeTarget(ctx.path, ctx.body, ctx.context.returned)
        if (target) {
          await ctx.context.internalAdapter.deleteUserSessions(target)
          await forgetTrustedDevices(target)
        }
        if (ctx.path !== '/oauth2/register') return
        logRegistration(ctx.context.returned, ctx.headers, config.clientIpHeader)
        const clientId = (ctx.context.returned as { client_id?: unknown } | undefined)?.client_id
        // Tagged so `db:cleanup` only ever deletes self-registered clients, never server-created ones.
        if (typeof clientId === 'string') await markDynamicClient(config.db, clientId)
      }),
    },
    databaseHooks: {
      // Staff never keep a trusted device. Checked once the record exists (after hooks run after the commit),
      // reading the user then: a promotion during the sign-in either deletes the record itself or is seen here.
      verification: {
        create: {
          after: async (row, ctx) => {
            if (!ctx || !isTrustedDeviceRecord(row) || !isStaffUser(await ctx.context.internalAdapter.findUserById(String(row.value)))) return
            await ctx.context.adapter.delete({ model: 'verification', where: [{ field: 'id', value: row.id }] })
          },
        },
      },
      user: {
        update: {
          after: async (user, ctx) => {
            const id = enrolledUser(ctx?.path, user)
            if (id) await ctx?.context.internalAdapter.deleteUserSessions(id)
          },
        },
      },
      session: {
        create: {
          // Every session starts in the user's first tenant, so a tenant is active before any client code runs.
          before: async (session, ctx) => {
            const user = await ctx?.context.internalAdapter.findUserById(session.userId)
            // false aborts the sign-in (see `staffSessionAllowed`); so does an unknown user (no endpoint context).
            if (!staffSessionAllowed(user, ctx?.path, ctx?.context.session?.user)) return false
            return { data: { ...session, activeOrganizationId: await findFirstTenantId(config.db, session.userId) } }
          },
          // Checked again once the session exists: a promotion between the check above and the insert would
          // otherwise leave a staff session that never passed 2FA (its sign-out ran before this session existed).
          after: async (session, ctx) => {
            if (!ctx) return
            const user = await ctx.context.internalAdapter.findUserById(session.userId)
            if (!staffSessionAllowed(user, ctx.path, ctx.context.session?.user)) await ctx.context.internalAdapter.deleteSession(session.token)
          },
        },
      },
    },
    plugins: [
      jwt(),
      // No business is deleted from the client: deleting it would drop its suspension (tenant_account cascades) while its
      // data and API keys stay. Removing a business is a platform action, not an owner's.
      organization({ ac, roles, disableOrganizationDeletion: true }),
      admin({ ac: platformAc, roles: platformRoles, adminRoles: ['superadmin'], defaultRole: 'user' }),
      // TOTP. `twoFactorEnabled` turns true only after the first code is verified.
      twoFactor({ issuer: 'CitasSaaS' }),
      // Keys belong to a tenant (organization); their scopes live in `permissions.saas`.
      apiKey([{ configId: API_KEY_CONFIG, defaultPrefix: 'org_', references: 'organization' }]),
      agentAuth({
        providerName: 'SaaS',
        providerDescription: 'Scheduling APIs for AI agents.',
        modes: ['delegated'],
        capabilities: [
          {
            name: 'whoami',
            description: 'Return the agent identity inside one tenant (organization).',
            input: { type: 'object', properties: { tenantId: { type: 'string' } }, required: ['tenantId'] },
          },
        ],
        async onExecute({ capability, arguments: args, agentSession }) {
          if (capability !== 'whoami') throw new Error(`Unsupported capability: ${capability}`)
          const tenantId = typeof args?.tenantId === 'string' ? args.tenantId : undefined
          if (!tenantId) throw new Error('tenantId is required')
          // The agent acts for the user who approved it, only in tenants where that user is a member.
          const memberRole = await findMemberRole(config.db, agentSession.user.id, tenantId)
          const principal = agentPrincipal({ userId: agentSession.user.id, tenantId, memberRole })
          authorizeAction(principal, 'agenda:own', tenantId)
          return { tenantId, role: principal.role }
        },
      }),
      mcp({
        // The same /login as the web (email or Google); it forwards the signed query so the authorization resumes.
        loginPage: `${config.webOrigin}/login`,
        consentPage: `${config.webOrigin}/consent`,
        resource: config.mcpResource,
        allowDynamicClientRegistration: config.dynamicClientRegistration ?? false,
        allowUnauthenticatedClientRegistration: config.dynamicClientRegistration ?? false,
        // A registration with only loopback http callbacks is a native client, which RFC 8252 lets use
        // http://localhost; anything else is a web client (https only). `registrationProblem` rejects
        // custom-scheme callbacks.
        clientRegistrationDefaultApplicationType: 'infer',
        // Per IP. Counters live in Postgres (see `rateLimit` below), so the limit holds across Lambdas.
        rateLimit: { register: { window: 3600, max: 10 } },
        // The consent is tied to the session's active tenant, so tokens say which tenant they act in.
        // No picker yet (shouldRedirect: false): a user in several tenants authorizes the active one.
        postLogin: {
          page: `${config.webOrigin}/select-tenant`,
          shouldRedirect: () => false,
          consentReferenceId: ({ session }) => consentTenant(session as { activeOrganizationId?: string | null }),
        },
        // `tenant_id` reflects membership at issue/refresh time only; consumers must re-authorize.
        customAccessTokenClaims: (info) => tenantClaims((userId, tenantId) => findMemberRole(config.db, userId, tenantId), info),
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: 'mcp-2026-07-28' }),
      i18n({ translations: locales }),
      openAPI(),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
