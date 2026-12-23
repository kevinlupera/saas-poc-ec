import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { organization } from './auth-schema.ts'
import type { Db } from './index.ts'
import { plan, planVersion, subscriptionEvent, tenantSubscription } from './platform-schema.ts'
import type { Tx } from './tenant.ts'

/** Mirrors `PlanTerms` in @saas/core (db does not depend on core). */
export interface PlanTermsRow {
  priceCents: number
  currency: string
  maxProfessionals: number | null
  maxLocations: number | null
  maxBookingsPerMonth: number | null
  whatsappCredits: number
  smsCredits: number
  modules: string[]
}

export interface PlanRow {
  id: string
  code: string
  name: string
  current: PlanTermsRow & { id: string; version: number; createdAt: Date }
  subscribers: { current: number; outdated: number }
}

/** SQLSTATE of a pg error, also when Drizzle wraps it in `cause`. */
const sqlState = (e: unknown): string | undefined => {
  const err = e as { code?: unknown; cause?: { code?: unknown } }
  const code = err?.cause?.code ?? err?.code
  return typeof code === 'string' ? code : undefined
}

const termsColumns = {
  priceCents: planVersion.priceCents,
  currency: planVersion.currency,
  maxProfessionals: planVersion.maxProfessionals,
  maxLocations: planVersion.maxLocations,
  maxBookingsPerMonth: planVersion.maxBookingsPerMonth,
  whatsappCredits: planVersion.whatsappCredits,
  smsCredits: planVersion.smsCredits,
  modules: planVersion.modules,
}

/** Plans with their current version and how many tenants are on it or on an older version. */
async function loadPlans(q: Db | Tx, planId?: string): Promise<PlanRow[]> {
  const rows = await q
    .select({ id: plan.id, code: plan.code, name: plan.name, versionId: planVersion.id, version: planVersion.version, createdAt: planVersion.createdAt, ...termsColumns })
    .from(plan)
    .innerJoin(planVersion, eq(planVersion.id, plan.currentVersionId))
    .where(planId ? eq(plan.id, planId) : undefined)
    .orderBy(asc(planVersion.currency), asc(planVersion.priceCents), asc(plan.code))
  if (!rows.length) return []
  // Counted per version and compared with the version read above, so a version published between the two queries
  // never mixes one version's number with another's counts.
  const counts = await q
    .select({ planId: planVersion.planId, versionId: tenantSubscription.planVersionId, n: sql<number>`count(*)::int` })
    .from(tenantSubscription)
    .innerJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
    .where(inArray(planVersion.planId, rows.map((r) => r.id)))
    .groupBy(planVersion.planId, tenantSubscription.planVersionId)
  return rows.map(({ id, code, name, versionId, version, createdAt, ...terms }) => {
    const mine = counts.filter((c) => c.planId === id)
    const current = mine.find((c) => c.versionId === versionId)?.n ?? 0
    const outdated = mine.filter((c) => c.versionId !== versionId).reduce((sum, c) => sum + c.n, 0)
    return { id, code, name, current: { id: versionId, version, createdAt, ...terms }, subscribers: { current, outdated } }
  })
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/**
 * Driven adapter for the core `PlanCatalog` port (structurally typed: db does not import core). Platform tables only,
 * so it uses the bare `db`; it never touches a business table.
 */
export function makePlanCatalog(db: Db) {
  return {
    list: () => loadPlans(db),

    async create(input: { code: string; name: string; terms: PlanTermsRow; actorId: string }): Promise<PlanRow | 'code_taken'> {
      try {
        return await db.transaction(async (tx) => {
          const [created] = await tx.insert(plan).values({ code: input.code, name: input.name }).returning({ id: plan.id })
          const [v] = await tx
            .insert(planVersion)
            .values({ planId: created!.id, version: 1, ...input.terms, createdBy: input.actorId })
            .returning({ id: planVersion.id })
          await tx.update(plan).set({ currentVersionId: v!.id }).where(eq(plan.id, created!.id))
          return (await loadPlans(tx, created!.id))[0]!
        })
      } catch (e) {
        if (sqlState(e) === '23505') return 'code_taken'
        throw e
      }
    },

    async publishVersion(planId: string, input: { name: string; terms: PlanTermsRow; actorId: string }): Promise<PlanRow | 'not_found'> {
      if (!isUuid(planId)) return 'not_found'
      return db.transaction(async (tx) => {
        // Locked: two edits at once get consecutive versions instead of one failing on the unique (plan_id, version).
        const [locked] = await tx.select({ id: plan.id }).from(plan).where(eq(plan.id, planId)).for('update')
        if (!locked) return 'not_found' as const
        const [last] = await tx.select({ version: planVersion.version }).from(planVersion).where(eq(planVersion.planId, planId)).orderBy(desc(planVersion.version)).limit(1)
        const [v] = await tx
          .insert(planVersion)
          .values({ planId, version: (last?.version ?? 0) + 1, ...input.terms, createdBy: input.actorId })
          .returning({ id: planVersion.id })
        await tx.update(plan).set({ name: input.name, currentVersionId: v!.id, updatedAt: sql`now()` }).where(eq(plan.id, planId))
        return (await loadPlans(tx, planId))[0]!
      })
    },

    async migrateSubscribers(planId: string, input: { actorId: string; reason: string }): Promise<{ migrated: number; version: number } | 'not_found'> {
      if (!isUuid(planId)) return 'not_found'
      return db.transaction(async (tx) => {
        // Locked against a concurrent new version: everyone ends on the version this transaction read as current.
        const [locked] = await tx.select({ current: plan.currentVersionId }).from(plan).where(eq(plan.id, planId)).for('update')
        if (!locked?.current) return 'not_found' as const
        const [target] = await tx.select({ version: planVersion.version }).from(planVersion).where(eq(planVersion.id, locked.current))
        const version = target!.version
        const outdated = await tx
          .select({ organizationId: tenantSubscription.organizationId, from: tenantSubscription.planVersionId })
          .from(tenantSubscription)
          .innerJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
          .where(and(eq(planVersion.planId, planId), ne(tenantSubscription.planVersionId, locked.current)))
          .for('update', { of: tenantSubscription })
        if (!outdated.length) return { migrated: 0, version }
        await tx
          .update(tenantSubscription)
          .set({ planVersionId: locked.current, updatedAt: sql`now()` })
          .where(inArray(tenantSubscription.organizationId, outdated.map((o) => o.organizationId)))
        await tx.insert(subscriptionEvent).values(
          outdated.map((o) => ({
            organizationId: o.organizationId,
            kind: 'migrated' as const,
            fromPlanVersionId: o.from,
            toPlanVersionId: locked.current!,
            actorId: input.actorId,
            reason: input.reason,
          })),
        )
        return { migrated: outdated.length, version }
      })
    },

    async assignPlan(tenantId: string, planId: string, input: { actorId: string; reason: string }): Promise<'ok' | 'plan_not_found' | 'tenant_not_found'> {
      if (!isUuid(planId)) return 'plan_not_found'
      return db.transaction(async (tx) => {
        // FOR SHARE waits for a publish in flight (FOR UPDATE); READ COMMITTED then re-reads the locked row, so the
        // tenant gets the version that is current once the publish commits.
        const [target] = await tx.select({ current: plan.currentVersionId }).from(plan).where(eq(plan.id, planId)).for('share')
        if (!target?.current) return 'plan_not_found' as const
        // Serializes changes to this tenant's plan: a tenant with no subscription has no row to lock, so two first
        // assignments would both read "no previous plan". NO KEY UPDATE does not block Better Auth's member inserts.
        const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        if (!org) return 'tenant_not_found' as const
        const [before] = await tx
          .select({ planVersionId: tenantSubscription.planVersionId, status: tenantSubscription.status })
          .from(tenantSubscription)
          .where(eq(tenantSubscription.organizationId, tenantId))
          // Also waits for a migration in flight that moves this tenant, so `from` is what it really leaves.
          .for('update')
        // Already there: nothing changes and nothing is recorded. Except a trial: staff putting a business on a plan
        // ends its trial (SA-08), even on the plan it was trying, so it does not expire later.
        if (before?.planVersionId === target.current && before.status !== 'trial') return 'ok' as const
        const endsTrial = before?.status === 'trial' ? { status: 'active' as const, trialEndsAt: null, preTrialPlanVersionId: null } : {}
        await tx
          .insert(tenantSubscription)
          .values({ organizationId: tenantId, planVersionId: target.current })
          .onConflictDoUpdate({ target: tenantSubscription.organizationId, set: { planVersionId: target.current, ...endsTrial, updatedAt: sql`now()` } })
        await tx.insert(subscriptionEvent).values({
          organizationId: tenantId,
          kind: 'assigned',
          fromPlanVersionId: before?.planVersionId ?? null,
          toPlanVersionId: target.current,
          actorId: input.actorId,
          reason: input.reason,
        })
        return 'ok' as const
      })
    },
  }
}

export type PlanCatalogAdapter = ReturnType<typeof makePlanCatalog>
