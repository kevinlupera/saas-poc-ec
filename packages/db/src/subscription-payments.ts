import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { organization, user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { subscriptionPayment } from './platform-schema.ts'
import { SUBSCRIPTION_HISTORY_LIMIT } from './tenant-admin.ts'

/** Mirrors `NewPayment` in @saas/core (db does not depend on core). */
export interface NewPaymentRow {
  amountCents: number
  currency: string
  method: 'transfer' | 'cash' | 'card'
  paidOn: string
  reference: string | null
  payerName: string | null
  note: string | null
  actorId: string
}

/** Mirrors `StoredPayment` in @saas/core. */
export interface StoredPaymentRow extends Omit<NewPaymentRow, 'actorId'> {
  id: string
  recordedAt: Date
  recordedBy: string
  voided: { at: Date; by: string; reason: string } | null
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

const recorder = alias(user, 'recorder')
const voider = alias(user, 'voider')

/** Driven adapter for the core `SubscriptionPayments` port (SA-18). Platform data: whole rows, masked by the core use cases. */
export function makeSubscriptionPayments(db: Db) {
  const p = subscriptionPayment
  async function load(where: ReturnType<typeof eq>): Promise<StoredPaymentRow[]> {
    const rows = await db
      .select({ payment: p, recorderEmail: recorder.email, voiderEmail: voider.email })
      .from(p)
      .leftJoin(recorder, eq(recorder.id, p.recordedBy))
      .leftJoin(voider, eq(voider.id, p.voidedBy))
      .where(where)
      .orderBy(desc(p.paidOn), desc(p.recordedAt), desc(p.id))
      .limit(SUBSCRIPTION_HISTORY_LIMIT)
    return rows.map(({ payment: r, recorderEmail, voiderEmail }) => ({
      id: r.id,
      amountCents: r.amountCents,
      currency: r.currency,
      method: r.method,
      paidOn: r.paidOn,
      reference: r.reference,
      payerName: r.payerName,
      note: r.note,
      recordedAt: r.recordedAt,
      recordedBy: recorderEmail ?? r.recordedBy,
      // The three void columns are set together (check constraint).
      voided: r.voidedAt && { at: r.voidedAt, by: voiderEmail ?? r.voidedBy!, reason: r.voidReason! },
    }))
  }
  const exists = async (tenantId: string) => (await db.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId))).length > 0

  return {
    async list(tenantId: string): Promise<StoredPaymentRow[] | 'not_found'> {
      if (!(await exists(tenantId))) return 'not_found'
      return load(eq(p.organizationId, tenantId))
    },

    async record(tenantId: string, { actorId, ...input }: NewPaymentRow): Promise<StoredPaymentRow | 'not_found' | 'reference_taken'> {
      if (!(await exists(tenantId))) return 'not_found'
      // The unique index decides, so two requests at once cannot both record one transfer.
      const [created] = await db
        .insert(p)
        .values({ organizationId: tenantId, ...input, recordedBy: actorId })
        .onConflictDoNothing()
        .returning({ id: p.id })
      return created ? (await load(eq(p.id, created.id)))[0]! : 'reference_taken'
    },

    async void(tenantId: string, paymentId: string, input: { actorId: string; reason: string }): Promise<StoredPaymentRow | 'not_found' | 'already_voided'> {
      if (!isUuid(paymentId)) return 'not_found'
      const own = and(eq(p.id, paymentId), eq(p.organizationId, tenantId))!
      const [voided] = await db
        .update(p)
        .set({ voidedAt: sql`clock_timestamp()`, voidedBy: input.actorId, voidReason: input.reason })
        .where(and(own, isNull(p.voidedAt)))
        .returning({ id: p.id })
      const [row] = await load(own)
      if (!row) return 'not_found'
      return voided ? row : 'already_voided'
    },
  }
}

export type SubscriptionPaymentsAdapter = ReturnType<typeof makeSubscriptionPayments>
