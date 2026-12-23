import { and, asc, eq, gt, isNotNull, lte, sql } from 'drizzle-orm'
import { member, organization, user } from './auth-schema.ts'
import { location } from './scheduling-schema.ts'
import { withTenant } from './tenant.ts'
import type { Db } from './index.ts'
import { plan, planVersion, subscriptionEvent, tenantAccount, tenantStatusEvent, tenantSubscription, trialPolicy } from './platform-schema.ts'

/** Mirrors `StoredTrialPolicy` in @saas/core (db does not depend on core). */
export interface TrialPolicyRow {
  days: number
  onExpiry: 'free' | 'block'
  freePlanId: string | null
  freePlanName: string | null
  freePlanIsFree: boolean
  updatedAt: Date
  updatedBy: string
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/** Who does the scheduled job's changes, in the histories. */
export const TRIAL_JOB_ACTOR = 'system:trials'

/** Driven adapter for the core `TrialStore` port (SA-08). Platform tables, plus the owner's email from Better Auth. */
export function makeTrialStore(db: Db) {
  return {
    async getPolicy(): Promise<TrialPolicyRow> {
      const [row] = await db
        .select({
          days: trialPolicy.days,
          onExpiry: trialPolicy.onExpiry,
          freePlanId: trialPolicy.freePlanId,
          freePlanName: plan.name,
          freePlanIsFree: sql<boolean>`coalesce(${planVersion.priceCents} = 0, false)`,
          updatedAt: trialPolicy.updatedAt,
          updatedBy: sql<string>`coalesce(${user.email}, ${trialPolicy.updatedBy})`,
        })
        .from(trialPolicy)
        .leftJoin(plan, eq(plan.id, trialPolicy.freePlanId))
        .leftJoin(planVersion, eq(planVersion.id, plan.currentVersionId))
        .leftJoin(user, eq(user.id, trialPolicy.updatedBy))
      // Seeded by the migration; the defaults stand in only for a database that lost the row.
      return row ?? { days: 14, onExpiry: 'block', freePlanId: null, freePlanName: null, freePlanIsFree: false, updatedAt: new Date(0), updatedBy: 'default' }
    },

    async setPolicy(input: { days: number; onExpiry: 'free' | 'block'; freePlanId: string | null; actorId: string }): Promise<'ok' | 'plan_not_found' | 'plan_not_free'> {
      return db.transaction(async (tx) => {
        if (input.freePlanId) {
          if (!isUuid(input.freePlanId)) return 'plan_not_found' as const
          // Locked: a new version that costs money cannot be published while this checks the price.
          const [current] = await tx
            .select({ price: planVersion.priceCents })
            .from(plan)
            .innerJoin(planVersion, eq(planVersion.id, plan.currentVersionId))
            .where(eq(plan.id, input.freePlanId))
            .for('share', { of: plan })
          if (!current) return 'plan_not_found' as const
          if (current.price !== 0) return 'plan_not_free' as const
        }
        const values = { days: input.days, onExpiry: input.onExpiry, freePlanId: input.freePlanId, updatedBy: input.actorId, updatedAt: sql`now()` }
        await tx.insert(trialPolicy).values(values).onConflictDoUpdate({ target: trialPolicy.id, set: values })
        return 'ok' as const
      })
    },

    async startTrial(tenantId: string, input: { planId: string; endsAt: Date; actorId: string; reason: string }) {
      if (!isUuid(input.planId)) return 'plan_not_found' as const
      return db.transaction(async (tx) => {
        const [target] = await tx.select({ current: plan.currentVersionId }).from(plan).where(eq(plan.id, input.planId)).for('share')
        if (!target?.current) return 'plan_not_found' as const
        // Same lock as plan changes and suspensions: one change to this tenant's platform state at a time.
        const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        if (!org) return 'tenant_not_found' as const
        const [account] = await tx
          .select({ trialStartedAt: tenantAccount.trialStartedAt, suspendedAt: tenantAccount.suspendedAt })
          .from(tenantAccount)
          .where(eq(tenantAccount.organizationId, tenantId))
        if (account?.trialStartedAt) return 'trial_already_used' as const
        if (account?.suspendedAt) return 'tenant_suspended' as const
        const [before] = await tx
          .select({ planVersionId: tenantSubscription.planVersionId, price: planVersion.priceCents })
          .from(tenantSubscription)
          .innerJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
          .where(eq(tenantSubscription.organizationId, tenantId))
          .for('update', { of: tenantSubscription })
        // A trial replaces the plan, and its end does not give a paid plan back: only for a business with no plan or
        // on one that costs 0 (the version it is on, which is what it pays).
        if (before && before.price !== 0) return 'paid_plan' as const
        await tx
          .insert(tenantAccount)
          .values({ organizationId: tenantId, trialStartedAt: sql`now()` })
          .onConflictDoUpdate({ target: tenantAccount.organizationId, set: { trialStartedAt: sql`now()`, updatedAt: sql`now()` } })
        const values = { planVersionId: target.current, status: 'trial' as const, trialEndsAt: input.endsAt, preTrialPlanVersionId: before?.planVersionId ?? null }
        await tx
          .insert(tenantSubscription)
          .values({ organizationId: tenantId, ...values })
          .onConflictDoUpdate({ target: tenantSubscription.organizationId, set: { ...values, updatedAt: sql`now()` } })
        await tx.insert(subscriptionEvent).values({
          organizationId: tenantId,
          kind: 'assigned',
          fromPlanVersionId: before?.planVersionId ?? null,
          toPlanVersionId: target.current,
          actorId: input.actorId,
          reason: `Prueba hasta ${input.endsAt.toISOString().slice(0, 10)}: ${input.reason}`.slice(0, 500),
        })
        return 'ok' as const
      })
    },

    async endingTrials(now: Date, until: Date) {
      const rows = await db
        .select({
          tenantId: tenantSubscription.organizationId,
          businessName: organization.name,
          endsAt: tenantSubscription.trialEndsAt,
          // The oldest owner: the one who created the business, when there are several.
          ownerEmail: sql<string | null>`(select u.email from ${member} m join ${user} u on u.id = m.user_id where m.organization_id = ${tenantSubscription.organizationId} and m.role = 'owner' order by m.created_at limit 1)`,
          preTrialPlanName: plan.name,
        })
        .from(tenantSubscription)
        .innerJoin(organization, eq(organization.id, tenantSubscription.organizationId))
        .leftJoin(planVersion, eq(planVersion.id, tenantSubscription.preTrialPlanVersionId))
        .leftJoin(plan, eq(plan.id, planVersion.planId))
        .where(and(eq(tenantSubscription.status, 'trial'), gt(tenantSubscription.trialEndsAt, now), lte(tenantSubscription.trialEndsAt, until)))
        .orderBy(asc(tenantSubscription.trialEndsAt))
      // The first location's time zone, as the plan's monthly window uses: business data, read as that tenant. A
      // failed read only costs the notice its local date (the platform's zone instead), never the run.
      const zoneOf = async (tenantId: string) => {
        try {
          const [zone] = await withTenant(db, tenantId, (tx) => tx.select({ timeZone: location.timeZone }).from(location).orderBy(asc(location.createdAt), asc(location.id)).limit(1))
          return zone?.timeZone ?? null
        } catch {
          return null
        }
      }
      const result = []
      for (const r of rows) result.push({ ...r, endsAt: r.endsAt!, timeZone: await zoneOf(r.tenantId) })
      return result
    },

    async expiredTrials(now: Date) {
      const rows = await db
        .select({ tenantId: tenantSubscription.organizationId, endsAt: tenantSubscription.trialEndsAt })
        .from(tenantSubscription)
        .where(and(eq(tenantSubscription.status, 'trial'), isNotNull(tenantSubscription.trialEndsAt), lte(tenantSubscription.trialEndsAt, now)))
        .orderBy(asc(tenantSubscription.trialEndsAt))
      return rows.map((r) => ({ ...r, endsAt: r.endsAt! }))
    },

    async expire(tenantId: string, endsAt: Date, action: { onExpiry: 'free' | 'block'; freePlanId: string | null }): Promise<'moved' | 'blocked' | 'skipped'> {
      return db.transaction(async (tx) => {
        // Free plan first, as plan changes lock it first: the same order, so no deadlock with them. Its current version
        // must still cost 0: staff may have published a paid version since the policy was set.
        const [free] =
          action.onExpiry === 'free' && action.freePlanId
            ? await tx
                .select({ current: plan.currentVersionId })
                .from(plan)
                .innerJoin(planVersion, eq(planVersion.id, plan.currentVersionId))
                .where(and(eq(plan.id, action.freePlanId), eq(planVersion.priceCents, 0)))
                .for('share', { of: plan })
            : []
        await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        const [sub] = await tx
          .select({ planVersionId: tenantSubscription.planVersionId, preTrial: tenantSubscription.preTrialPlanVersionId })
          .from(tenantSubscription)
          .where(and(eq(tenantSubscription.organizationId, tenantId), eq(tenantSubscription.status, 'trial'), sql`date_trunc('milliseconds', ${tenantSubscription.trialEndsAt}) = ${endsAt}`))
          .for('update')
        // Compared to the millisecond: the job read the end as a JS date. Staff changed it meanwhile (a plan, another trial end): that decision stands.
        if (!sub) return 'skipped' as const
        // `free`: back to the plan it had (it cost 0, as `startTrial` requires, and a version never changes), else to the
        // policy's free plan. A business keeps its own free plan rather than drop to the standard one.
        const next = action.onExpiry === 'free' ? (sub.preTrial ?? free?.current ?? null) : null
        if (next) {
          await tx
            .update(tenantSubscription)
            .set({ planVersionId: next, status: 'active', trialEndsAt: null, preTrialPlanVersionId: null, updatedAt: sql`now()` })
            .where(eq(tenantSubscription.organizationId, tenantId))
          await tx.insert(subscriptionEvent).values({
            organizationId: tenantId,
            kind: 'assigned',
            fromPlanVersionId: sub.planVersionId,
            toPlanVersionId: next,
            actorId: TRIAL_JOB_ACTOR,
            reason: sub.preTrial ? 'Fin de la prueba: vuelve a su plan anterior' : 'Fin de la prueba: pasa al plan gratis',
          })
          return 'moved' as const
        }
        // `block`, or a free plan that is gone or costs money now: read-only until staff decide (a suspension, as SA-03).
        // It leaves the trial's plan, so a later reactivation does not hand it a paid plan: back to the plan it had
        // before (one that cost 0, as `startTrial` requires) or to no plan.
        if (sub.preTrial) {
          await tx
            .update(tenantSubscription)
            .set({ planVersionId: sub.preTrial, status: 'active', trialEndsAt: null, preTrialPlanVersionId: null, updatedAt: sql`now()` })
            .where(eq(tenantSubscription.organizationId, tenantId))
          await tx.insert(subscriptionEvent).values({
            organizationId: tenantId,
            kind: 'assigned',
            fromPlanVersionId: sub.planVersionId,
            toPlanVersionId: sub.preTrial,
            actorId: TRIAL_JOB_ACTOR,
            reason: 'Fin de la prueba sin plan pagado: vuelve a su plan anterior',
          })
        } else {
          await tx.delete(tenantSubscription).where(eq(tenantSubscription.organizationId, tenantId))
        }
        const [account] = await tx.select({ suspendedAt: tenantAccount.suspendedAt }).from(tenantAccount).where(eq(tenantAccount.organizationId, tenantId))
        if (!account?.suspendedAt) {
          await tx
            .insert(tenantAccount)
            .values({ organizationId: tenantId, suspendedAt: sql`now()` })
            .onConflictDoUpdate({ target: tenantAccount.organizationId, set: { suspendedAt: sql`now()`, updatedAt: sql`now()` } })
          await tx.insert(tenantStatusEvent).values({
            organizationId: tenantId,
            kind: 'suspended',
            actorId: TRIAL_JOB_ACTOR,
            reason: sub.preTrial ? 'Fin de la prueba sin plan pagado' : 'Fin de la prueba sin plan pagado: queda sin plan hasta que el equipo asigne uno',
          })
        }
        return 'blocked' as const
      })
    },
  }
}

export type TrialStoreAdapter = ReturnType<typeof makeTrialStore>
