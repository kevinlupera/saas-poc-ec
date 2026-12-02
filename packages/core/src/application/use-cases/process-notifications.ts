import { DEFAULT_RETRY_POLICY, nextAttemptAfterFailure, type RetryPolicy } from '../../domain/retry-policy.ts'
import type { AttemptResult, DeliveryAttempt, Notification, NotificationChannel, NotificationQueue } from '../ports/out/notification-queue.ts'
import { DeliveryUncertainError, type NotificationSender } from '../ports/out/notification-sender.ts'
import type { TenantDirectory } from '../ports/out/tenant-directory.ts'

export interface ProcessNotificationsSummary {
  sent: number
  retrying: number
  failed: number
}

/** Driving port: one worker run. Call it on a schedule; runs may overlap safely. */
export type ProcessNotifications = () => Promise<ProcessNotificationsSummary>

export interface ProcessNotificationsDeps {
  queue: NotificationQueue
  tenants: TenantDirectory
  /** Providers per channel in fallback order: the first is the primary. */
  senders: Record<NotificationChannel, readonly NotificationSender[]>
  retry?: RetryPolicy
  now?: () => Date
  /** Messages claimed per tenant and run. */
  batchSize?: number
  /**
   * How long a message stays reserved for this worker. The lease is renewed right before each message
   * is sent, so it must cover one message's sends, every fallback provider included.
   */
  leaseMs?: number
}

const MAX_ERROR_LENGTH = 500

export const makeProcessNotifications = ({
  queue,
  tenants,
  senders,
  retry = DEFAULT_RETRY_POLICY,
  now = () => new Date(),
  batchSize = 50,
  leaseMs = 5 * 60_000,
}: ProcessNotificationsDeps): ProcessNotifications => {
  for (const [channel, list] of Object.entries(senders)) {
    if (list.length === 0) throw new Error(`No notification sender configured for channel ${channel}`)
  }

  /**
   * Tries each provider in order until one accepts; every try is logged. An uncertain delivery stops the
   * fallback: the message is retried later with the same idempotency key, which the provider deduplicates.
   * ponytail: a provider without idempotency (SMTP) can still send twice if the worker dies after it accepted.
   */
  async function deliver(message: Notification): Promise<{ deliveries: DeliveryAttempt[]; result: AttemptResult }> {
    const deliveries: DeliveryAttempt[] = []
    // Per message, not per attempt; message ids are unique, so the key fits Resend's 256 characters.
    const idempotencyKey = `notification/${message.tenantId}/${message.id}`
    for (const sender of senders[message.channel]) {
      try {
        await sender.send({ to: message.to, subject: message.subject, text: message.text, html: message.html }, { idempotencyKey })
        deliveries.push({ provider: sender.provider, outcome: 'sent', at: now() })
        return { deliveries, result: { status: 'sent' } }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        deliveries.push({ provider: sender.provider, outcome: 'failed', error: reason.slice(0, MAX_ERROR_LENGTH), at: now() })
        if (error instanceof DeliveryUncertainError) break
      }
    }
    const nextAttemptAt = nextAttemptAfterFailure(retry, message.attempts, now())
    return { deliveries, result: nextAttemptAt ? { status: 'pending', nextAttemptAt } : { status: 'failed' } }
  }

  return async () => {
    const summary: ProcessNotificationsSummary = { sent: 0, retrying: 0, failed: 0 }
    // Tenant by tenant: the queue is under RLS, so each claim only ever sees one tenant's rows.
    for (const tenantId of await tenants.listTenantIds()) {
      const due = await queue.claimDue(tenantId, { now: now(), limit: batchSize, leaseMs, maxAttempts: retry.maxAttempts })
      for (const message of due) {
        // The batch may have outlived its lease while earlier messages were sent: if another run
        // reclaimed this one meanwhile, it sends it, not us.
        if (!(await queue.renewLease(tenantId, message.id, message.attempts, { now: now(), leaseMs }))) continue
        const { deliveries, result } = await deliver(message)
        await queue.recordAttempt(tenantId, message.id, message.attempts, deliveries, result)
        if (result.status === 'sent') summary.sent++
        else if (result.status === 'pending') summary.retrying++
        else summary.failed++
      }
    }
    return summary
  }
}
