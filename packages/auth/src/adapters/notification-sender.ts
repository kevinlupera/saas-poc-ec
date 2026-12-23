import {
  makeEnqueueNotification,
  makeProcessNotifications,
  type NotificationSender,
  type ProcessNotificationsDeps,
} from '@saas/core'
import { createNotificationQueue, createTenantDirectory, type Db } from '@saas/db'
import { resendSender, smtpSender, type SendEmail } from './email.ts'

/** Adapts an email transport to the NotificationSender port; `provider` is the name in the delivery log. */
export function emailNotificationSender(provider: string, send: SendEmail): NotificationSender {
  return { provider, send: ({ to, subject, text, html }, options) => send({ to, subject, text, html }, options) }
}

export const resendNotificationSender = (config: Parameters<typeof resendSender>[0]) => emailNotificationSender('resend', resendSender(config))
export const smtpNotificationSender = (config: Parameters<typeof smtpSender>[0]) => emailNotificationSender('smtp', smtpSender(config))

/** The mail provider of the API config (`cfg.mail` in the composition root). */
export type MailConfig =
  | ({ kind: 'resend' } & Parameters<typeof resendSender>[0])
  | ({ kind: 'smtp' } & Parameters<typeof smtpSender>[0])

/**
 * Wires the Postgres queue into the core use cases for the composition root: `enqueue` to queue
 * messages, `process` for one worker run (to be scheduled, e.g. EventBridge on Lambda).
 * The email providers come from the global providers staff configure (SA-17, `emailProviders`), read at the start of
 * each run, in their order: the next is a fallback used only when one fails clearly. Staff opt into a fallback by
 * enabling a second provider; it can send an email twice in one crash case (docs/notification-delivery.md, D7).
 * With none enabled, the API mail config is the one provider, never a fallback chain: Resend when configured
 * (production), else SMTP (Mailpit).
 */
export function createNotifications(
  db: Db,
  { mail, emailProviders, ...options }: Omit<ProcessNotificationsDeps, 'queue' | 'tenants' | 'senders'> & { mail: MailConfig; emailProviders?: () => Promise<NotificationSender[]> },
) {
  const queue = createNotificationQueue(db)
  const tenants = createTenantDirectory(db)
  const configured = mail.kind === 'resend' ? resendNotificationSender(mail) : smtpNotificationSender(mail)
  return {
    enqueue: makeEnqueueNotification(queue),
    process: async () => {
      let fromRegistry: NotificationSender[] = []
      try {
        fromRegistry = emailProviders ? await emailProviders() : []
      } catch (error) {
        // The registry could not be read: the mail config still sends, rather than nothing at all.
        console.error(JSON.stringify({ level: 'error', msg: 'email providers unreadable', error: error instanceof Error ? error.name : 'unknown' }))
      }
      const email = fromRegistry.length ? fromRegistry : [configured]
      // The mail config stays on standby, so a message pinned to it (an uncertain Resend delivery before global
      // providers were turned on) keeps going to it alone.
      return makeProcessNotifications({ ...options, senders: { email }, standby: { email: [configured] }, queue, tenants })()
    },
  }
}
