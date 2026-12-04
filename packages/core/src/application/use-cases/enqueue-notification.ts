import type { NewNotification, Notification, NotificationQueue } from '../ports/out/notification-queue.ts'

export class InvalidNotificationError extends Error {
  override readonly name = 'InvalidNotificationError'
}

/**
 * Driving port: queue a message for the worker. Idempotent per tenant on `idempotencyKey`
 * (e.g. `appointment:<id>:reminder-24h`): enqueueing it again returns the existing message with `created: false`.
 */
export type EnqueueNotification = (tenantId: string, notification: NewNotification) => Promise<{ notification: Notification; created: boolean }>

export const makeEnqueueNotification =
  (queue: NotificationQueue): EnqueueNotification =>
  async (tenantId, notification) => {
    if (!tenantId) throw new InvalidNotificationError('tenantId is required')
    if (!notification.idempotencyKey.trim()) throw new InvalidNotificationError('idempotencyKey is required')
    if (!notification.to.trim()) throw new InvalidNotificationError('recipient is required')
    return queue.enqueue(tenantId, notification)
  }
