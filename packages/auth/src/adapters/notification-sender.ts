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

/**
 * Wires the Postgres queue into the core use cases for the composition root: `enqueue` to queue
 * messages, `process` for one worker run (to be scheduled, e.g. EventBridge on Lambda).
 */
export function createNotifications(db: Db, options: Omit<ProcessNotificationsDeps, 'queue' | 'tenants'>) {
  const queue = createNotificationQueue(db)
  return {
    enqueue: makeEnqueueNotification(queue),
    process: makeProcessNotifications({ ...options, queue, tenants: createTenantDirectory(db) }),
  }
}
