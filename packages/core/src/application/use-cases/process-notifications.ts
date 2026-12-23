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
  /**
   * Providers no longer in the chain that a pinned message may still need (e.g. the mail config once global
   * providers are on), so a message whose delivery was uncertain keeps going to the provider that may have sent it.
   */
  standby?: Partial<Record<NotificationChannel, readonly NotificationSender[]>>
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
  standby = {},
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
   * fallback and pins the message to that provider: every later attempt goes to it alone, with the same idempotency
   * key, which the provider deduplicates, even if the chain changed meanwhile. A pinned provider that is gone gets no
   * substitute (the message could arrive twice): the attempt fails and the message runs out of retries.
   * ponytail: a provider without idempotency (SMTP) can still send twice if the worker dies after it accepted.
   */
  async function deliver(message: Notification): Promise<{ deliveries: DeliveryAttempt[]; result: AttemptResult | 'lease_lost' }> {
    const deliveries: DeliveryAttempt[] = []
    // Per message, not per attempt; message ids are unique, so the key fits Resend's 256 characters.
    const idempotencyKey = `notification/${message.tenantId}/${message.id}`
    const pinned = message.pinnedProvider
    const chain = pinned
      ? [...senders[message.channel], ...(standby[message.channel] ?? [])].filter((s) => s.provider === pinned).slice(0, 1)
      : senders[message.channel]
    let pinProvider = pinned ?? undefined
    if (pinned && !chain.length) {
      deliveries.push({ provider: pinned, outcome: 'failed', error: 'Provider no longer configured; not sent through another one, which could deliver it twice', at: now() })
    }
    // Pinned to a provider that cannot tell a repeat (SMTP), after a worker died sending through it: it may have
    // sent the message, and sending again would be a second copy. It ends here, not confirmed.
    if (pinned && chain[0]?.idempotent === false) {
      deliveries.push({ provider: pinned, outcome: 'failed', error: 'An earlier attempt may have sent it and this provider cannot tell a repeat; not sent again', at: now() })
      return { deliveries, result: { status: 'failed' } }
    }
    for (const sender of chain) {
      // Renewed before each provider, noting which one: a worker that dies mid-send leaves the message pinned to it.
      // Lost to another run (the batch outlived its lease): that run sends it, not this one.
      if (!(await queue.renewLease(message.tenantId, message.id, message.attempts, { now: now(), leaseMs, sendingThrough: sender.provider }))) {
        return { deliveries, result: 'lease_lost' }
      }
      try {
        await sender.send({ to: message.to, subject: message.subject, text: message.text, html: message.html }, { idempotencyKey })
        deliveries.push({ provider: sender.provider, outcome: 'sent', at: now() })
        return { deliveries, result: { status: 'sent' } }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        deliveries.push({ provider: sender.provider, outcome: 'failed', error: reason.slice(0, MAX_ERROR_LENGTH), at: now() })
        if (error instanceof DeliveryUncertainError) {
          // Without idempotency a retry would be a second copy: the message ends here, not confirmed.
          if (sender.idempotent === false) return { deliveries, result: { status: 'failed' } }
          pinProvider = sender.provider
          break
        }
        // A clear refusal: this provider did not send it, so a worker dying now must not pin the message to it.
        if (!(await queue.renewLease(message.tenantId, message.id, message.attempts, { now: now(), leaseMs, sendingThrough: null }))) {
          return { deliveries, result: 'lease_lost' }
        }
      }
    }
    const nextAttemptAt = nextAttemptAfterFailure(retry, message.attempts, now())
    return { deliveries, result: nextAttemptAt ? { status: 'pending', nextAttemptAt, ...(pinProvider ? { pinProvider } : {}) } : { status: 'failed' } }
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
        if (result === 'lease_lost') {
          // Only the tries made are logged: the message is the other run's now, so its state is not touched.
          if (deliveries.length) await queue.recordAttempt(tenantId, message.id, message.attempts, deliveries, { status: 'pending', nextAttemptAt: now() })
          continue
        }
        await queue.recordAttempt(tenantId, message.id, message.attempts, deliveries, result)
        if (result.status === 'sent') summary.sent++
        else if (result.status === 'pending') summary.retrying++
        else summary.failed++
      }
    }
    return summary
  }
}
