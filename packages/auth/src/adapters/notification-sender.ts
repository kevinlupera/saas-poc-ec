import {
  makeEnqueueNotification,
  makeProcessNotifications,
  type NotificationSender,
  type ProcessNotificationsDeps,
} from '@saas/core'
import { createNotificationQueue, createTenantDirectory, type Db } from '@saas/db'
import { resendSender, smtpSender, type SendEmail } from './email.ts'

/** Adapts an email transport to the NotificationSender port; `provider` is the name in the delivery log. */
export function emailNotificationSender(provider: string, send: SendEmail, { idempotent = true }: { idempotent?: boolean } = {}): NotificationSender {
  return { provider, idempotent, send: ({ to, subject, text, html }, options) => send({ to, subject, text, html }, options) }
}

export const resendNotificationSender = (config: Parameters<typeof resendSender>[0]) => emailNotificationSender('resend', resendSender(config))
/** SMTP has no idempotency key: an uncertain delivery through it is never retried. */
export const smtpNotificationSender = (config: Parameters<typeof smtpSender>[0]) => emailNotificationSender('smtp', smtpSender(config), { idempotent: false })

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
  { mail, emailProviders, ...options }: Omit<ProcessNotificationsDeps, 'queue' | 'tenants' | 'senders'> & {
    mail: MailConfig
    /** The enabled global email providers in order (`chain`), and the turned-off ones (`standby`, for pinned messages). */
    emailProviders?: () => Promise<{ chain: NotificationSender[]; standby?: NotificationSender[] }>
  },
) {
  const queue = createNotificationQueue(db)
  const tenants = createTenantDirectory(db)
  const configured = mail.kind === 'resend' ? resendNotificationSender(mail) : smtpNotificationSender(mail)
  return {
    enqueue: makeEnqueueNotification(queue),
    process: async () => {
      let fromRegistry: { chain: NotificationSender[]; standby?: NotificationSender[] } = { chain: [] }
      try {
        fromRegistry = emailProviders ? await emailProviders() : { chain: [] }
      } catch (error) {
        // The provider list could not be read (a provider whose credentials cannot be opened is only skipped, so this
        // is the database). This run sends nothing: without the list, a message could go to the wrong provider or
        // spend a retry on one it is pinned to. The queue keeps every message for the next run.
        console.error(JSON.stringify({ level: 'error', msg: 'email providers unreadable, run skipped', error: error instanceof Error ? error.name : 'unknown' }))
        return { sent: 0, retrying: 0, failed: 0 }
      }
      const email = fromRegistry.chain.length ? fromRegistry.chain : [configured]
      // Turned-off providers and the mail config stay on standby: a message pinned to one of them (an uncertain
      // delivery) keeps going to it alone, and is never handed to the chain.
      const standby = [...(fromRegistry.standby ?? []), configured]
      return makeProcessNotifications({ ...options, senders: { email }, standby: { email: standby }, queue, tenants })()
    },
  }
}
