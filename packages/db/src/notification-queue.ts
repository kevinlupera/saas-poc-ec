// Postgres implementation of the NotificationQueue and TenantDirectory ports of @saas/core.
// @saas/db does not depend on core, so the shapes are structural; the composition root checks them.
import { and, asc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm'
import type { Db } from './index.ts'
import { organization } from './auth-schema.ts'
import { notification, notificationDelivery } from './notification-schema.ts'
import { withTenant } from './tenant.ts'

type Status = 'pending' | 'processing' | 'sent' | 'failed'

export interface QueuedNotificationInput {
  idempotencyKey: string
  channel: 'email'
  to: string
  subject: string
  text: string
  html: string
  notBefore?: Date
}

export interface DeliveryRecord {
  provider: string
  outcome: 'sent' | 'failed'
  error?: string
  at: Date
}

export type AttemptOutcome = { status: 'sent' } | { status: 'pending'; nextAttemptAt: Date; pinProvider?: string } | { status: 'failed' }

const toNotification = (row: typeof notification.$inferSelect) => ({
  id: row.id,
  tenantId: row.tenantId,
  idempotencyKey: row.idempotencyKey,
  channel: row.channel as 'email',
  status: row.status as Status,
  attempts: row.attempts,
  nextAttemptAt: row.nextAttemptAt,
  pinnedProvider: row.pinnedProvider,
  to: row.recipient,
  subject: row.subject,
  text: row.bodyText,
  html: row.bodyHtml,
})

export function createNotificationQueue(db: Db) {
  return {
    /** Idempotent on (tenant, idempotencyKey): a repeated key returns the stored message untouched. */
    enqueue: (tenantId: string, input: QueuedNotificationInput) =>
      withTenant(db, tenantId, async (tx) => {
        const [inserted] = await tx
          .insert(notification)
          .values({
            tenantId,
            idempotencyKey: input.idempotencyKey,
            channel: input.channel,
            recipient: input.to,
            subject: input.subject,
            bodyText: input.text,
            bodyHtml: input.html,
            nextAttemptAt: input.notBefore,
          })
          .onConflictDoNothing({ target: [notification.tenantId, notification.idempotencyKey] })
          .returning()
        if (inserted) return { notification: toNotification(inserted), created: true }
        // A new statement sees a concurrent enqueue of the same key once it committed.
        const [existing] = await tx
          .select()
          .from(notification)
          .where(and(eq(notification.tenantId, tenantId), eq(notification.idempotencyKey, input.idempotencyKey)))
        if (!existing) throw new Error('Notification vanished during enqueue')
        return { notification: toNotification(existing), created: false }
      }),

    /**
     * Claims due messages (pending and due, or processing with an expired lease) and starts their next
     * attempt. `FOR UPDATE SKIP LOCKED`: concurrent workers skip rows another one is claiming instead
     * of waiting for them or claiming them twice. An expired message that already used its last
     * attempt (its worker kept dying) is failed instead of reclaimed.
     */
    claimDue: (tenantId: string, { now, limit, leaseMs, maxAttempts }: { now: Date; limit: number; leaseMs: number; maxAttempts: number }) =>
      withTenant(db, tenantId, async (tx) => {
        const expired = and(eq(notification.status, 'processing'), lte(notification.lockedUntil, now))
        const exhausted = tx
          .select({ id: notification.id })
          .from(notification)
          .where(and(eq(notification.tenantId, tenantId), expired, gte(notification.attempts, maxAttempts)))
          .for('update', { skipLocked: true })
        await tx.update(notification).set({ status: 'failed', lockedUntil: null, updatedAt: now }).where(inArray(notification.id, exhausted))

        const due = tx
          .select({ id: notification.id })
          .from(notification)
          .where(
            and(
              eq(notification.tenantId, tenantId),
              or(
                and(eq(notification.status, 'pending'), lte(notification.nextAttemptAt, now)),
                and(expired, lt(notification.attempts, maxAttempts)),
              ),
            ),
          )
          .orderBy(asc(notification.nextAttemptAt))
          .limit(limit)
          .for('update', { skipLocked: true })
        const rows = await tx
          .update(notification)
          .set({
            status: 'processing',
            attempts: sql`${notification.attempts} + 1`,
            lockedUntil: new Date(now.getTime() + leaseMs),
            // The last attempt died while sending through a provider: it may have sent, so only that one may retry.
            pinnedProvider: sql`coalesce(${notification.pinnedProvider}, ${notification.sendingProvider})`,
            sendingProvider: null,
            updatedAt: now,
          })
          .where(inArray(notification.id, due))
          .returning()
        return rows.map(toNotification).sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
      }),

    /**
     * Extends the lease of attempt `attempt`; false when another run reclaimed the message. The row lock
     * of this update serializes it with a concurrent reclaim, so exactly one of them wins.
     */
    renewLease: (tenantId: string, id: string, attempt: number, { now, leaseMs, sendingThrough }: { now: Date; leaseMs: number; sendingThrough?: string | null }) =>
      withTenant(db, tenantId, async (tx) => {
        const renewed = await tx
          .update(notification)
          .set({ lockedUntil: new Date(now.getTime() + leaseMs), updatedAt: now, ...(sendingThrough !== undefined ? { sendingProvider: sendingThrough } : {}) })
          .where(and(eq(notification.id, id), eq(notification.status, 'processing'), eq(notification.attempts, attempt)))
          .returning({ id: notification.id })
        return renewed.length > 0
      }),

    /** Logs the attempt's deliveries; moves the message only if this attempt still holds it. */
    recordAttempt: (tenantId: string, id: string, attempt: number, deliveries: DeliveryRecord[], result: AttemptOutcome) =>
      withTenant(db, tenantId, async (tx) => {
        if (deliveries.length > 0) {
          await tx.insert(notificationDelivery).values(
            deliveries.map((d) => ({
              tenantId,
              notificationId: id,
              attempt,
              provider: d.provider,
              outcome: d.outcome,
              error: d.error ?? null,
              attemptedAt: d.at,
            })),
          )
        }
        await tx
          .update(notification)
          .set({
            status: result.status,
            lockedUntil: null,
            nextAttemptAt: result.status === 'pending' ? result.nextAttemptAt : undefined,
            // Once pinned, a message stays pinned: a later attempt never clears it.
            pinnedProvider: result.status === 'pending' && result.pinProvider ? result.pinProvider : undefined,
            sendingProvider: null,
            sentAt: result.status === 'sent' ? (deliveries.findLast((d) => d.outcome === 'sent')?.at ?? sql`now()`) : undefined,
            updatedAt: sql`now()`,
          })
          .where(and(eq(notification.id, id), eq(notification.status, 'processing'), eq(notification.attempts, attempt)))
      }),
  }
}

/** Tenant ids from the organization table (not under RLS), so the worker never needs to bypass RLS. */
export function createTenantDirectory(db: Db) {
  return {
    listTenantIds: async () => (await db.select({ id: organization.id }).from(organization).orderBy(organization.id)).map((r) => r.id),
  }
}
