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
  freePlanId: string
  freePlanName: string
  freePlanIsFree: boolean
  updatedAt: Date
  updatedBy: string
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/** Who does the scheduled job's changes, in the histories. */
export const TRIAL_JOB_ACTOR = 'system:trials'

/**
 * Scalar subquery: the version of plan `planId` a business lands on for free. Its current version if that costs 0, else
 * its latest version that did; never a paid one (null if it never cost 0).
 */
export const freeVersionOf = (planId: string) => sql`(
  select v.id from ${planVersion} v join ${plan} p on p.id = v.plan_id
  where v.plan_id = ${planId} and v.price_cents = 0
  order by (v.id = p.current_version_id) desc, v.version desc limit 1)`

/** Driven adapter for the core `TrialStore` port (SA-08). Platform tables, plus the owner's email from Better Auth. */
export function makeTrialStore(db: Db) {
  return {
    async getPolicy(): Promise<TrialPolicyRow> {
      const [row] = await db
        .select({
          days: trialPolicy.days,
          onExpiry: trialPolicy.onExpiry,
          freePlanId: trialPolicy.freePlanId,
          freePlanName: sql<string>`${plan.name}`,
          freePlanIsFree: sql<boolean>`coalesce(${planVersion.priceCents} = 0, false)`,
          updatedAt: trialPolicy.updatedAt,
          updatedBy: sql<string>`coalesce(${user.email}, ${trialPolicy.updatedBy})`,
        })
        .from(trialPolicy)
        .innerJoin(plan, eq(plan.id, trialPolicy.freePlanId))
        .innerJoin(planVersion, eq(planVersion.id, plan.currentVersionId))
        .leftJoin(user, eq(user.id, trialPolicy.updatedBy))
      // Seeded by migration 0013 and never deleted.
      if (!row) throw new Error('trial_policy has no row: run the migrations')
      return row
    },

    async setPolicy(input: { days: number; onExpiry: 'free' | 'block'; freePlanId: string; actorId: string }): Promise<'ok' | 'plan_not_found' | 'plan_not_free'> {
      if (!isUuid(input.freePlanId)) return 'plan_not_found' as const
      return db.transaction(async (tx) => {
        // Locked: a new version that costs money cannot be published while this checks the price.
        const [current] = await tx
          .select({ price: planVersion.priceCents })
          .from(plan)
          .innerJoin(planVersion, eq(planVersion.id, plan.currentVersionId))
          .where(eq(plan.id, input.freePlanId))
          .for('share', { of: plan })
        if (!current) return 'plan_not_found' as const
        if (current.price !== 0) return 'plan_not_free' as const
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

    async expire(tenantId: string, endsAt: Date, action: { onExpiry: 'free' | 'block'; freePlanId: string }): Promise<'moved' | 'blocked' | 'skipped'> {
      return db.transaction(async (tx) => {
        // Same lock as plan changes and suspensions: one change to this tenant's platform state at a time.
        await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        const [sub] = await tx
          .select({ planVersionId: tenantSubscription.planVersionId, preTrial: tenantSubscription.preTrialPlanVersionId })
          .from(tenantSubscription)
          .where(and(eq(tenantSubscription.organizationId, tenantId), eq(tenantSubscription.status, 'trial'), sql`date_trunc('milliseconds', ${tenantSubscription.trialEndsAt}) = ${endsAt}`))
          .for('update')
        // Compared to the millisecond: the job read the end as a JS date. Staff changed it meanwhile (a plan, another
        // trial end): that decision stands.
        if (!sub) return 'skipped' as const
        // Where it lands: the plan it had before the trial (it cost 0, as `startTrial` requires), else the free plan;
        // at the plan's current version if that costs 0 (staff may have migrated its subscribers meanwhile), else at its
        // latest version that did. Never the trial's plan, never a paid one.
        const [preTrialPlan] = sub.preTrial ? await tx.select({ planId: planVersion.planId }).from(planVersion).where(eq(planVersion.id, sub.preTrial)) : []
        const { rows } = await tx.execute<{ id: string | null }>(
          preTrialPlan ? sql`select coalesce(${freeVersionOf(preTrialPlan.planId)}, ${freeVersionOf(action.freePlanId)}) as id` : sql`select ${freeVersionOf(action.freePlanId)} as id`,
        )
        const next = rows[0]?.id ?? null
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
            reason: `Fin de la prueba${action.onExpiry === 'block' ? ' sin plan pagado' : ''}: ${sub.preTrial ? 'vuelve a su plan anterior' : 'pasa al plan gratis'}`,
          })
        } else {
          // Not reachable while the policy names a plan that once cost 0 (`setPolicy` checks it): no free version to
          // land on. Read-only with no plan until staff assign one; the suspension below records it.
          await tx.delete(tenantSubscription).where(eq(tenantSubscription.organizationId, tenantId))
        }
        if (action.onExpiry === 'free' && next) return 'moved' as const
        // `block` (or nowhere to land): read-only until staff decide, as SA-03.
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
            reason: next ? 'Fin de la prueba sin plan pagado' : 'Fin de la prueba sin plan pagado: queda sin plan hasta que el equipo asigne uno',
          })
        }
        return 'blocked' as const
      })
    },
  }
}

export type TrialStoreAdapter = ReturnType<typeof makeTrialStore>
