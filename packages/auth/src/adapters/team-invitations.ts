import { DeliveryUncertainError, INVITATION_DAYS, type OwnerEmailResult, type Role, type TeamInvitationMailer } from '@saas/core'
import { escapeHtml, type SendEmail } from './email.ts'

const ROLE_NAMES: Record<Role, string> = { owner: 'dueño', admin: 'administrador', recepcion: 'recepción', profesional: 'profesional' }
/** Whoever creates a business picks its name, and it goes out from our domain: one line, and short. */
const MAX_NAME = 80

/** The link is what lets its reader accept: a fragment, so it reaches no server log on the way to the page. */
export function teamInvitationEmail(input: { to: string; businessName: string; role: Role; invitationId: string }, webOrigin: string) {
  const link = `${webOrigin}/negocio#invitacion=${encodeURIComponent(input.invitationId)}`
  const oneLine = input.businessName.replace(/\s+/g, ' ').trim()
  const name = oneLine.length > MAX_NAME ? `${oneLine.slice(0, MAX_NAME)}…` : oneLine
  const intro = `Te invitaron a unirte al equipo de ${name} en CitasSaaS con el rol de ${ROLE_NAMES[input.role]}. La invitación vence en ${INVITATION_DAYS} días`
  const how = `Para aceptarla, abre el enlace y entra con ${input.to}. Si todavía no tienes cuenta, créala con ese email, confírmalo y vuelve a abrir este enlace.`
  const ignore = 'Si no esperabas este mensaje, ignóralo y no compartas el enlace.'
  return {
    to: input.to,
    subject: `Te invitaron al equipo de ${name} en CitasSaaS`,
    text: `${intro}:\n\n${link}\n\n${how}\n\n${ignore}`,
    html: `<p>${escapeHtml(intro)}.</p><p><a href="${escapeHtml(link)}">Ver la invitación</a></p><p>${escapeHtml(how)}</p><p>${escapeHtml(ignore)}</p>`,
  }
}

/** Driven adapter for the core `TeamInvitationMailer` port (NA-13). Sent at once, not queued: the inviter is told the result. */
export const makeTeamInvitationMailer = (options: { sendEmail: SendEmail; webOrigin: string }): TeamInvitationMailer => ({
  send: (input) =>
    options.sendEmail(teamInvitationEmail(input, options.webOrigin)).then(
      (): OwnerEmailResult => 'sent',
      (error: unknown): OwnerEmailResult => {
        // The failure kind only: never the link or the recipient.
        console.error(JSON.stringify({ level: 'error', msg: 'email failed', subject: 'team invitation', error: error instanceof Error ? error.name : 'unknown' }))
        return error instanceof DeliveryUncertainError ? 'uncertain' : 'failed'
      },
    ),
})
