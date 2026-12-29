// Composition root: the only place that knows core, auth and db together.
// Config arrives as `unknown` (Nitro runtimeConfig) and is validated here, so this file
// has no Nitro auto-imports and typechecks the same from api and web.
import { betterAuthIdentity, createAuth, createNotifications, makeOwnerInvitations, makeTeamInvitationMailer, makeSecretBox, mcpPrincipal, providerEmailSender, providerTester, resendSender, secretsKey, smtpSender } from '@saas/auth'
import { authorizeAction, INVITATION_DAYS, makeTeamUseCases, MAX_INVITATIONS_PER_DAY, mayManageRole, makeAuthenticateRequest, makeBookAppointment, makeModuleUseCases, makePlanUseCases, makeDefaultMessageUseCases, makeTemplateUseCases, makeTenantUseCases, makeTrialUseCases, makePaymentUseCases, makeBusinessUseCases, makeOnboardingUseCases, makeProviderUseCases, makeScheduleUseCases, makeServiceUseCases, weekdaysOutside, type ProviderKind, type TemplateContent } from '@saas/core'
import { createDb, findMemberRole, isTenantSuspended, makeBookingRepository, makeDefaultMessages, makeModuleCatalog, makePlanCatalog, makeTemplateCatalog, makeTenantAdmin, makeTrialStore, makeSubscriptionPayments, makeBusinessProvisioning, makeBusinessOnboarding, makeProviderRegistry, makeScheduleRepository, makeServiceRepository, makeTeamRepository, revokePasswordResetTokens } from '@saas/db'
import { z } from 'zod'

const ConfigSchema = z.object({
  authSecret: z.string().min(32, 'NITRO_AUTH_SECRET must be at least 32 chars'),
  databaseUrl: z.string().min(1),
  authBaseUrl: z.url(),
  webOrigin: z.string().min(1),
  mcpResource: z.url(),
  resendApiKey: z.string().default(''),
  emailFrom: z.string().default(''),
  smtpHost: z.string().min(1).default('localhost'),
  smtpPort: z.coerce.number().int().positive().default(1025),
  googleClientId: z.string().default(''),
  googleClientSecret: z.string().default(''),
  // NITRO_PROVIDER_SECRETS_KEY: 32 bytes in base64, seals the global providers' credentials (SA-17). Required in
  // production; elsewhere unset derives one from the auth secret.
  providerSecretsKey: z.string().trim().default(''),
  // NITRO_OAUTH_DCR_ENABLED: 'true' / 'false'; unset = on outside production only.
  // NITRO_CLIENT_IP_HEADER: header with the client IP for rate limits. Empty = x-forwarded-for outside production.
  clientIpHeader: z.string().trim().toLowerCase().default(''),
  oauthDcrEnabled: z.union([z.boolean(), z.enum(['true', 'false', '']).transform((v) => (v === '' ? undefined : v === 'true'))]).optional(),
})

type Env = { production: boolean }

/** Cross-field rules. Issues carry key names only, never values. */
const rules = (env: Env) => (cfg: z.infer<typeof ConfigSchema>, ctx: z.RefinementCtx) => {
  const missing = (key: string) => ctx.addIssue({ code: 'custom', path: [key], message: 'required' })
  // Production never falls back to local SMTP.
  if (env.production && !cfg.resendApiKey) missing('resendApiKey')
  if ((env.production || cfg.resendApiKey) && !cfg.emailFrom) missing('emailFrom')
  // Clients can send x-forwarded-for themselves: production must name a header its edge sets.
  if (env.production && !cfg.clientIpHeader) missing('clientIpHeader')
  if (env.production && !cfg.providerSecretsKey) missing('providerSecretsKey')
  if (cfg.providerSecretsKey && Buffer.from(cfg.providerSecretsKey, 'base64').length !== 32) {
    ctx.addIssue({ code: 'custom', path: ['providerSecretsKey'], message: 'must be 32 bytes in base64' })
  }
  if (cfg.googleClientId && !cfg.googleClientSecret) missing('googleClientSecret')
  if (cfg.googleClientSecret && !cfg.googleClientId) missing('googleClientId')
  // MCP is served by this API at `/mcp`, so the resource URL (token audience) must be exactly that.
  // Zod 4 still runs refinements after a format issue: skip when authBaseUrl already failed as a URL.
  if (URL.canParse(cfg.authBaseUrl) && cfg.mcpResource !== new URL('/mcp', cfg.authBaseUrl).href) {
    ctx.addIssue({ code: 'custom', path: ['mcpResource'], message: 'must be <API origin>/mcp' })
  }
}

const resolve = (env: Env) => ({ clientIpHeader, resendApiKey, emailFrom, smtpHost, smtpPort, googleClientId, googleClientSecret, oauthDcrEnabled, ...cfg }: z.infer<typeof ConfigSchema>) => ({
  ...cfg,
  clientIpHeader: clientIpHeader || 'x-forwarded-for',
  // Open client registration: anyone can create an OAuth client, so production needs an explicit opt-in.
  oauthDcrEnabled: oauthDcrEnabled ?? !env.production,
  production: env.production,
  mail: resendApiKey
    ? { kind: 'resend' as const, apiKey: resendApiKey, from: emailFrom }
    : { kind: 'smtp' as const, host: smtpHost, port: smtpPort, from: emailFrom || 'no-reply@localhost' },
  google: googleClientId ? { clientId: googleClientId, clientSecret: googleClientSecret } : undefined,
})

/** A pg error raised for a write of a suspended tenant (SA-03), also when wrapped. */
export { isTenantSuspendedError } from '@saas/db'

/** Validates runtime config. Error names the offending keys only, never their values. */
export function parseConfig(rawConfig: unknown, env: Env = { production: process.env.NODE_ENV === 'production' }) {
  const result = ConfigSchema.superRefine(rules(env)).transform(resolve(env)).safeParse(rawConfig)
  if (result.success) return result.data
  const keys = [...new Set(result.error.issues.map((i) => i.path.join('.')))].join(', ')
  throw new Error(`Invalid server configuration: ${keys}`)
}

let cached: ReturnType<typeof build> | undefined

/** The longest one email may take while a request waits for it. */
const REQUEST_SEND_LIMIT_MS = 20_000

function build(rawConfig: unknown) {
  const cfg = parseConfig(rawConfig)
  const db = createDb(cfg.databaseUrl)
  // Sent while a request waits (Better Auth's emails, the owner's invitation, SA-05): bounded well under an edge's
  // limit (API Gateway answers 504 at about 29 s), so a slow mail service ends as an uncertain send the API can report.
  const sendEmail = cfg.mail.kind === 'resend' ? resendSender({ ...cfg.mail, timeoutMs: REQUEST_SEND_LIMIT_MS }) : smtpSender({ ...cfg.mail, timeoutMs: REQUEST_SEND_LIMIT_MS, deadlineMs: REQUEST_SEND_LIMIT_MS })
  const providerRegistry = makeProviderRegistry<ProviderKind>(db, makeSecretBox(secretsKey(cfg.providerSecretsKey, cfg.authSecret)), (providerId) =>
    // Sealed with another key (NITRO_PROVIDER_SECRETS_KEY changed): skipped until staff enter its credentials again.
    console.error(JSON.stringify({ level: 'error', msg: 'provider credentials unreadable', providerId })),
  )
  // The queue's email providers: the enabled global providers in order (SA-17), else the mail config.
  const notifications = createNotifications(db, {
    mail: cfg.mail,
    emailProviders: async () => {
      const { enabled, disabled } = await providerRegistry.channelWithSecrets('email')
      return { chain: enabled.map((p) => providerEmailSender(p)), standby: disabled.map((p) => providerEmailSender(p)) }
    },
  })
  const auth = createAuth({
    db,
    secret: cfg.authSecret,
    baseURL: cfg.authBaseUrl,
    trustedOrigins: [cfg.webOrigin],
    webOrigin: cfg.webOrigin,
    mcpResource: cfg.mcpResource,
    google: cfg.google,
    dynamicClientRegistration: cfg.oauthDcrEnabled,
    relaxedAuthRateLimits: !cfg.production,
    clientIpHeader: cfg.clientIpHeader,
    sendEmail,
  })
  return {
    cfg,
    auth,
    authenticate: makeAuthenticateRequest(betterAuthIdentity(auth)),
    /** MCP tool caller, from verified access-token claims plus current membership. */
    authenticateMcp: (claims: Record<string, unknown>) => mcpPrincipal(claims, (userId, tenantId) => findMemberRole(db, userId, tenantId)),
    authorize: authorizeAction,
    /** Rule 2: books through the slot re-check and the database's no-overlap guarantee. */
    bookAppointment: makeBookAppointment({ bookings: makeBookingRepository(db) }),
    /** SA-07: plans and tenant subscriptions, for platform staff. */
    plans: makePlanUseCases(makePlanCatalog(db), makeModuleCatalog(db)),
    /** SA-01 onward: tenants as platform staff see them. */
    tenants: makeTenantUseCases(makeTenantAdmin(db)),
    /** SA-18: payments tenants made to the platform; soporte gets them masked. */
    payments: makePaymentUseCases(makeSubscriptionPayments(db)),
    /** SA-13: vertical templates. Content is typed as core's: core checks it before storing, and it is read back as stored. */
    templates: makeTemplateUseCases(makeTemplateCatalog<TemplateContent>(db), makeModuleCatalog(db)),
    /** SA-15: the platform's default messages to clients. */
    defaultMessages: makeDefaultMessageUseCases(makeDefaultMessages(db)),
    /** SA-08: the trial policy, trials, and the job that sends notices and ends trials (notices go through the queue). */
    trials: makeTrialUseCases(makeTrialStore(db), notifications.enqueue, (error, { tenantId, step }) =>
      // One structured line per failed step; the job goes on with the other businesses and retries this one next run.
      console.error(JSON.stringify({ level: 'error', msg: 'trial job step failed', tenantId, step, error: error instanceof Error ? error.message : String(error) })),
    ),
    /** SA-05: assisted business creation; the owner's link to set a password is Better Auth's reset link. */
    businesses: makeBusinessUseCases(makeBusinessProvisioning(db), makeOwnerInvitations(auth, { sendEmail, webOrigin: cfg.webOrigin, revokeEarlierLinks: (userId) => revokePasswordResetTokens(db, userId) }), makeTrialStore(db)),
    /** NA-01: owners register their business and choose its type. */
    onboarding: makeOnboardingUseCases(makeBusinessOnboarding<TemplateContent>(db)),
    /** NA-06: the services a business sells. */
    services: makeServiceUseCases(makeServiceRepository(db)),
    /** NA-13: members, invitations and their place in the agenda. */
    team: makeTeamUseCases(
      makeTeamRepository(db, { mayManageRole, invitationDays: INVITATION_DAYS, maxInvitationsPerDay: MAX_INVITATIONS_PER_DAY }),
      makeTeamInvitationMailer({ sendEmail, webOrigin: cfg.webOrigin }),
    ),
    /** NA-14: opening hours and each professional's week. */
    schedules: makeScheduleUseCases(makeScheduleRepository(db, { weekdaysOutside })),
    /** SA-17: global providers, credentials sealed with NITRO_PROVIDER_SECRETS_KEY. */
    providers: makeProviderUseCases(providerRegistry, providerTester),
    /** The notification queue: `process` is one worker run (to be scheduled). */
    notifications,
    /** SA-14: the module catalog and which modules each business has on. */
    modules: makeModuleUseCases(makeModuleCatalog(db)),
    /** SA-03: for writes outside the tables Postgres guards (API keys are Better Auth rows). */
    tenantSuspended: (tenantId: string) => isTenantSuspended(db, tenantId),
  }
}

/** Built once per Lambda container. */
export const getContainer = (rawConfig: unknown) => (cached ??= build(rawConfig))
