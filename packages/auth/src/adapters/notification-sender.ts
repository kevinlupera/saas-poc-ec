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
 * One provider, never a fallback chain: Resend when configured (production), else SMTP (Mailpit).
 * A Resend -> SMTP fallback could send an email twice (docs/notification-delivery.md, D7).
 */
export function createNotifications(db: Db, { mail, ...options }: Omit<ProcessNotificationsDeps, 'queue' | 'tenants' | 'senders'> & { mail: MailConfig }) {
  const queue = createNotificationQueue(db)
  const sender = mail.kind === 'resend' ? resendNotificationSender(mail) : smtpNotificationSender(mail)
  return {
    enqueue: makeEnqueueNotification(queue),
    process: makeProcessNotifications({ ...options, senders: { email: [sender] }, queue, tenants: createTenantDirectory(db) }),
  }
}
