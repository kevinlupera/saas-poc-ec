import { randomBytes } from 'node:crypto'
import { DeliveryUncertainError, type OwnerEmailResult } from '@saas/core'
import type { SendEmail } from './email.ts'

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** How long the owner's link to set a first password works (SA-05). After that, "¿Olvidaste tu contraseña?" sends a new one. */
export const OWNER_INVITATION_DAYS = 7

/**
 * Right after staff create the business (`justCreated`) the email says so; sent again later it only says the person
 * is the owner, since an owner may also have created the business themselves.
 */
const opening = (businessName: string, justCreated: boolean) =>
  justCreated ? `Creamos ${businessName} en CitasSaaS y tú eres su dueño.` : `Eres dueño de ${businessName} en CitasSaaS.`

export function ownerInvitationEmail(to: string, businessName: string, link: string, justCreated = true) {
  const intro = `${opening(businessName, justCreated)} Para entrar, crea tu contraseña con este enlace (vence en ${OWNER_INVITATION_DAYS} días)`
  return {
    to,
    subject: justCreated ? `Tu negocio ${businessName} está listo en CitasSaaS` : `Crea tu contraseña de CitasSaaS para ${businessName}`,
    text: `${intro}:\n\n${link}\n\nSi el enlace vence, pide uno nuevo en "¿Olvidaste tu contraseña?". Si no esperabas este mensaje, ignóralo.`,
    html: `<p>${escapeHtml(intro)}.</p><p><a href="${escapeHtml(link)}">Crear mi contraseña</a></p><p>Si el enlace vence, pide uno nuevo en "¿Olvidaste tu contraseña?". Si no esperabas este mensaje, ignóralo.</p>`,
  }
}

/** For an owner who already has a CitasSaaS password: no link to set one, only where to sign in. */
export function ownerAccessEmail(to: string, businessName: string, webOrigin: string, justCreated = true) {
  const link = `${webOrigin}/login`
  const intro = `${opening(businessName, justCreated)} Entra con tu cuenta de siempre`
  return {
    to,
    subject: justCreated ? `Tu negocio ${businessName} está listo en CitasSaaS` : `Tu acceso a ${businessName} en CitasSaaS`,
    text: `${intro}:\n\n${link}\n\nSi no esperabas este mensaje, ignóralo.`,
    html: `<p>${escapeHtml(intro)}.</p><p><a href="${escapeHtml(link)}">Iniciar sesión</a></p><p>Si no esperabas este mensaje, ignóralo.</p>`,
  }
}

/** What this adapter needs of Better Auth: its verification store and base URL (`auth.$context`). */
interface AuthContextLike {
  baseURL: string
  internalAdapter: { createVerificationValue(data: { value: string; identifier: string; expiresAt: Date }): Promise<unknown> }
}

/**
 * Driven adapter for the core `OwnerInvitations` port (SA-05). The link to set a first password is Better Auth's own
 * password reset link, with a longer life: a verification value made through Better Auth's adapter (so it is stored
 * as Better Auth stores its own), checked and consumed by its `/reset-password` endpoints. Sent at once, like Better
 * Auth's own emails, not through the notification queue: a live link must not sit in the queue's tables.
 */
export function makeOwnerInvitations(
  auth: { $context: Promise<AuthContextLike> },
  options: {
    sendEmail: SendEmail
    webOrigin: string
    /** Deletes the user's earlier unused password links, so only the newest email works. */
    revokeEarlierLinks: (userId: string) => Promise<void>
    now?: () => Date
  },
) {
  /**
   * `sent` once the mail service took the message; `uncertain` when it did not confirm (a timeout: it may still be
   * delivered); else `failed`. Both are logged.
   */
  const send = (message: ReturnType<typeof ownerInvitationEmail>): Promise<OwnerEmailResult> =>
    options.sendEmail(message).then(
      () => 'sent' as const,
      (error: unknown) => {
        // The failure kind only: never the link, token or recipient. Staff are told.
        console.error(JSON.stringify({ level: 'error', msg: 'email failed', subject: 'owner invitation', error: error instanceof Error ? error.name : 'unknown' }))
        return error instanceof DeliveryUncertainError ? ('uncertain' as const) : ('failed' as const)
      },
    )
  return {
    async invite({ owner, businessName, justCreated }: { owner: { userId: string; email: string; hasPassword: boolean }; businessName: string; justCreated: boolean }): Promise<OwnerEmailResult> {
      if (owner.hasPassword) return send(ownerAccessEmail(owner.email, businessName, options.webOrigin, justCreated))
      let link: string
      try {
        const ctx = await auth.$context
        await options.revokeEarlierLinks(owner.userId)
        const token = randomBytes(24).toString('base64url')
        const now = options.now?.() ?? new Date()
        await ctx.internalAdapter.createVerificationValue({
          value: owner.userId,
          identifier: `reset-password:${token}`,
          expiresAt: new Date(now.getTime() + OWNER_INVITATION_DAYS * 86_400_000),
        })
        link = `${ctx.baseURL}/reset-password/${token}?callbackURL=${encodeURIComponent(`${options.webOrigin}/restablecer-contrasena`)}`
      } catch (error) {
        // The business already exists: a failed link must not read as a failed creation. Logged, and answered as
        // failed (no email went), so staff are told to send it again.
        console.error(JSON.stringify({ level: 'error', msg: 'owner invitation link failed', error: error instanceof Error ? error.name : 'unknown' }))
        return 'failed'
      }
      return send(ownerInvitationEmail(owner.email, businessName, link, justCreated))
    },
  }
}
