import { alias } from 'drizzle-orm/pg-core'
import { and, asc, count, desc, eq, exists, gte, ilike, isNotNull, isNull, max, or, sql, type SQL } from 'drizzle-orm'
import { member, organization, session, user } from './auth-schema.ts'
import { appointment } from './appointment-schema.ts'
import { location, professional } from './scheduling-schema.ts'
import { withTenant } from './tenant.ts'
import type { Db } from './index.ts'
import { plan, planVersion, subscriptionEvent, tenantAccount, tenantStatusEvent, tenantSubscription } from './platform-schema.ts'

/** Mirrors `TenantListFilter` in @saas/core (db does not depend on core). */
export interface TenantListFilterRow {
  status?: 'trial' | 'active' | 'past_due' | 'suspended'
  plan?: string
  vertical?: string
  query?: string
  page: number
  pageSize: number
}

export interface TenantSummaryRow {
  id: string
  name: string
  slug: string
  createdAt: Date
  status: 'trial' | 'active' | 'past_due' | 'suspended'
  vertical: string | null
  ownerEmail: string | null
  plan: { id: string; code: string; name: string; version: number; outdated: boolean } | null
}

export interface TenantDetailRow extends TenantSummaryRow {
  usage: {
    professionals: { used: number; limit: number | null }
    locations: { used: number; limit: number | null }
    bookingsThisMonth: { used: number; limit: number | null }
    monthStart: Date
    timeZone: string
  }
  staff: { userId: string; name: string; email: string; role: string; joinedAt: Date }[]
  lastAccessAt: Date | null
  /** SA-08: when the running trial ends (null when not on trial), and whether the business ever had one. */
  trial: { endsAt: Date | null; used: boolean }
  statusHistory: { at: Date; kind: 'suspended' | 'reactivated'; actor: string; reason: string }[]
  subscriptionHistory: {
    at: Date
    kind: 'assigned' | 'migrated'
    from: { planCode: string; version: number } | null
    to: { planCode: string; version: number }
    actor: string
    reason: string
  }[]
}

/** How many plan changes, and how many suspensions and reactivations, the detail shows (newest first). */
export const SUBSCRIPTION_HISTORY_LIMIT = 50

/** `%` and `_` are LIKE wildcards: a search for `50%` must match the text `50%`. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/** Suspension wins over the subscription; no subscription reads as active (no plan, no limits). */
const statusSql = sql<TenantSummaryRow['status']>`case when ${tenantAccount.suspendedAt} is not null then 'suspended' else coalesce(${tenantSubscription.status}, 'active') end`

/** An owner of the organization whose email matches (the search covers every owner, the list shows the first). */
const ownerMatches = (pattern: string) =>
  exists(
    sql`(select 1 from ${member} join ${user} on ${user.id} = ${member.userId}
         where ${member.organizationId} = ${organization.id} and ${member.role} = 'owner' and ${ilike(user.email, pattern)})`,
  )

const firstOwnerEmail = sql<string | null>`(select ${user.email} from ${member} join ${user} on ${user.id} = ${member.userId}
  where ${member.organizationId} = ${organization.id} and ${member.role} = 'owner' order by ${member.createdAt}, ${member.id} limit 1)`

function conditions(filter: TenantListFilterRow): SQL | undefined {
  const where: (SQL | undefined)[] = []
  if (filter.status === 'suspended') where.push(isNotNull(tenantAccount.suspendedAt))
  else if (filter.status) {
    where.push(isNull(tenantAccount.suspendedAt))
    where.push(filter.status === 'active' ? sql`coalesce(${tenantSubscription.status}, 'active') = 'active'` : eq(tenantSubscription.status, filter.status))
  }
  if (filter.plan === 'none') where.push(isNull(tenantSubscription.organizationId))
  // An unknown or malformed plan id matches nothing (a uuid column cannot compare with arbitrary text).
  else if (filter.plan) where.push(isUuid(filter.plan) ? eq(planVersion.planId, filter.plan) : sql`false`)
  if (filter.vertical) where.push(eq(tenantAccount.vertical, filter.vertical))
  if (filter.query) {
    const pattern = `%${escapeLike(filter.query)}%`
    where.push(or(ilike(organization.name, pattern), ilike(organization.slug, pattern), ownerMatches(pattern)))
  }
  return and(...where)
}

type SummarySelect = {
  id: string
  name: string
  slug: string
  createdAt: Date
  status: TenantSummaryRow['status']
  vertical: string | null
  ownerEmail: string | null
  planId: string | null
  planCode: string | null
  planName: string | null
  planVersion: number | null
  planCurrent: string | null
  planVersionId: string | null
}

const toSummary = (r: SummarySelect): TenantSummaryRow => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  createdAt: r.createdAt,
  status: r.status,
  vertical: r.vertical,
  ownerEmail: r.ownerEmail,
  plan:
    r.planId && r.planCode && r.planName && r.planVersion !== null
      ? { id: r.planId, code: r.planCode, name: r.planName, version: r.planVersion, outdated: r.planCurrent !== r.planVersionId }
      : null,
})

const fromVersion = alias(planVersion, 'from_version')
const fromPlan = alias(plan, 'from_plan')
const toVersion = alias(planVersion, 'to_version')
const toPlan = alias(plan, 'to_plan')

/**
 * Driven adapter for the core `TenantAdmin` port (structurally typed: db does not import core). The list reads Better
 * Auth's tables and the platform tables with the bare `db`; the detail also counts a tenant's business rows, and does
 * that only inside `withTenant`.
 */
export function makeTenantAdmin(db: Db) {
  const from = (q: Pick<Db, 'select'>) =>
    q
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        createdAt: organization.createdAt,
        status: statusSql,
        vertical: tenantAccount.vertical,
        ownerEmail: firstOwnerEmail,
        planId: plan.id,
        planCode: plan.code,
        planName: plan.name,
        planVersion: planVersion.version,
        planCurrent: plan.currentVersionId,
        planVersionId: planVersion.id,
      })
      .from(organization)
      .leftJoin(tenantAccount, eq(tenantAccount.organizationId, organization.id))
      .leftJoin(tenantSubscription, eq(tenantSubscription.organizationId, organization.id))
      .leftJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
      .leftJoin(plan, eq(plan.id, planVersion.planId))

  return {
    async list(filter: TenantListFilterRow): Promise<{ items: TenantSummaryRow[]; page: number; pageSize: number; total: number; verticals: string[] }> {
      const where = conditions(filter)
      // One snapshot for the page, the total and the verticals, so they never disagree.
      return db.transaction(
        async (tx) => {
          const rows = await from(tx)
            .where(where)
            .orderBy(desc(organization.createdAt), asc(organization.id))
            .limit(filter.pageSize)
            .offset((filter.page - 1) * filter.pageSize)
          const [counted] = await tx
            .select({ total: count() })
            .from(organization)
            .leftJoin(tenantAccount, eq(tenantAccount.organizationId, organization.id))
            .leftJoin(tenantSubscription, eq(tenantSubscription.organizationId, organization.id))
            .leftJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
            .where(where)
          const verticals = await tx
            .selectDistinct({ vertical: tenantAccount.vertical })
            .from(tenantAccount)
            .where(isNotNull(tenantAccount.vertical))
            .orderBy(asc(tenantAccount.vertical))
          return {
            items: rows.map(toSummary),
            page: filter.page,
            pageSize: filter.pageSize,
            total: counted?.total ?? 0,
            verticals: verticals.map((v) => v.vertical!),
          }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
    },

    /**
     * SA-02: one tenant for support. Platform data in one read-only snapshot; the usage counts in a tenant
     * transaction (`withTenant`, RLS applies), counts only. The month is the plan limit's window: the time zone of
     * the tenant's first location (UTC without one), like `plan_limit_check`.
     */
    async detail(tenantId: string): Promise<TenantDetailRow | 'not_found'> {
      const platform = await db.transaction(
        async (tx) => {
          const [row] = await from(tx).where(eq(organization.id, tenantId)).limit(1)
          if (!row) return undefined
          const [trial] = await tx
            .select({ endsAt: tenantSubscription.trialEndsAt, startedAt: tenantAccount.trialStartedAt })
            .from(organization)
            .leftJoin(tenantSubscription, eq(tenantSubscription.organizationId, organization.id))
            .leftJoin(tenantAccount, eq(tenantAccount.organizationId, organization.id))
            .where(eq(organization.id, tenantId))
          const [limits] = await tx
            .select({ professionals: planVersion.maxProfessionals, locations: planVersion.maxLocations, bookings: planVersion.maxBookingsPerMonth })
            .from(tenantSubscription)
            .innerJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
            .where(eq(tenantSubscription.organizationId, tenantId))
          const staff = await tx
            .select({ userId: user.id, name: user.name, email: user.email, role: member.role, joinedAt: member.createdAt })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(eq(member.organizationId, tenantId))
            .orderBy(asc(member.createdAt), asc(member.id))
          // Last access of the tenant's team: the latest session activity of any member, through the indexed user_id.
          // A session does not say which tenant it worked in (tenant routes take it from the path), so a member of
          // several tenants counts in each. Staff impersonating a member are not the customer: left out.
          const [access] = await tx
            .select({ at: max(session.updatedAt) })
            .from(session)
            .innerJoin(member, and(eq(member.userId, session.userId), eq(member.organizationId, tenantId)))
            .where(isNull(session.impersonatedBy))
          const history = await tx
            .select({
              at: subscriptionEvent.at,
              kind: subscriptionEvent.kind,
              fromCode: fromPlan.code,
              fromVersion: fromVersion.version,
              toCode: toPlan.code,
              toVersion: toVersion.version,
              actorId: subscriptionEvent.actorId,
              actorEmail: user.email,
              reason: subscriptionEvent.reason,
            })
            .from(subscriptionEvent)
            .innerJoin(toVersion, eq(toVersion.id, subscriptionEvent.toPlanVersionId))
            .innerJoin(toPlan, eq(toPlan.id, toVersion.planId))
            .leftJoin(fromVersion, eq(fromVersion.id, subscriptionEvent.fromPlanVersionId))
            .leftJoin(fromPlan, eq(fromPlan.id, fromVersion.planId))
            .leftJoin(user, eq(user.id, subscriptionEvent.actorId))
            .where(eq(subscriptionEvent.organizationId, tenantId))
            .orderBy(desc(subscriptionEvent.at), desc(subscriptionEvent.id))
            .limit(SUBSCRIPTION_HISTORY_LIMIT)
          const statuses = await tx
            .select({ at: tenantStatusEvent.at, kind: tenantStatusEvent.kind, actorId: tenantStatusEvent.actorId, actorEmail: user.email, reason: tenantStatusEvent.reason })
            .from(tenantStatusEvent)
            .leftJoin(user, eq(user.id, tenantStatusEvent.actorId))
            .where(eq(tenantStatusEvent.organizationId, tenantId))
            .orderBy(desc(tenantStatusEvent.at), desc(tenantStatusEvent.id))
            .limit(SUBSCRIPTION_HISTORY_LIMIT)
          return { row, trial, limits, staff, access, history, statuses }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
      if (!platform) return 'not_found'

      const counts = await withTenant(db, tenantId, async (tx) => {
        const [zone] = await tx.select({ timeZone: location.timeZone }).from(location).orderBy(asc(location.createdAt), asc(location.id)).limit(1)
        const startOfMonth = async (z: string) => {
          const { rows } = await tx.execute<{ start: Date | string }>(sql`select date_trunc('month', now() at time zone ${z}) at time zone ${z} as start`)
          return new Date(rows[0]!.start)
        }
        // The first location's zone, resolved by Postgres exactly as `plan_limit_check` does (any case, abbreviations).
        // `location.time_zone` is free text: one Postgres rejects must not hide the whole detail, so it reads as UTC.
        // Tried in a savepoint, because a failed statement would abort the whole transaction.
        let tz = zone?.timeZone ?? 'UTC'
        let monthStart: Date
        try {
          monthStart = await tx.transaction(() => startOfMonth(tz))
        } catch {
          tz = 'UTC'
          monthStart = await startOfMonth(tz)
        }
        const [pros] = await tx.select({ n: count() }).from(professional).where(isNull(professional.archivedAt))
        const [locs] = await tx.select({ n: count() }).from(location)
        const [bookings] = await tx.select({ n: count() }).from(appointment).where(gte(appointment.createdAt, monthStart))
        return { professionals: pros?.n ?? 0, locations: locs?.n ?? 0, bookings: bookings?.n ?? 0, monthStart, timeZone: tz }
      })

      return {
        ...toSummary(platform.row),
        usage: {
          professionals: { used: counts.professionals, limit: platform.limits?.professionals ?? null },
          locations: { used: counts.locations, limit: platform.limits?.locations ?? null },
          bookingsThisMonth: { used: counts.bookings, limit: platform.limits?.bookings ?? null },
          monthStart: counts.monthStart,
          timeZone: counts.timeZone,
        },
        staff: platform.staff,
        lastAccessAt: platform.access?.at ?? null,
        trial: { endsAt: platform.trial?.endsAt ?? null, used: Boolean(platform.trial?.startedAt) },
        statusHistory: platform.statuses.map((s) => ({ at: s.at, kind: s.kind, actor: s.actorEmail ?? s.actorId, reason: s.reason })),
        subscriptionHistory: platform.history.map((h) => ({
          at: h.at,
          kind: h.kind,
          from: h.fromCode !== null && h.fromVersion !== null ? { planCode: h.fromCode, version: h.fromVersion } : null,
          to: { planCode: h.toCode, version: h.toVersion },
          // A staff member's email when the actor is a user; otherwise the stored actor id (e.g. a system job).
          actor: h.actorEmail ?? h.actorId,
          reason: h.reason,
        })),
      }
    },

    /**
     * SA-03: suspends the tenant. The organization row is locked FOR NO KEY UPDATE, which every write to the tenant's
     * data waits for (`tenant_writable_check` locks it FOR SHARE), so no write slips in after the suspension commits.
     */
    async suspend(tenantId: string, input: { actorId: string; reason: string }): Promise<'ok' | 'not_found' | 'already_suspended'> {
      return db.transaction(async (tx) => {
        const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        if (!org) return 'not_found' as const
        const [account] = await tx.select({ suspendedAt: tenantAccount.suspendedAt }).from(tenantAccount).where(eq(tenantAccount.organizationId, tenantId))
        if (account?.suspendedAt) return 'already_suspended' as const
        await tx
          .insert(tenantAccount)
          .values({ organizationId: tenantId, suspendedAt: sql`now()` })
          .onConflictDoUpdate({ target: tenantAccount.organizationId, set: { suspendedAt: sql`now()`, updatedAt: sql`now()` } })
        await tx.insert(tenantStatusEvent).values({ organizationId: tenantId, kind: 'suspended', actorId: input.actorId, reason: input.reason })
        return 'ok' as const
      })
    },

    /** SA-03: lifts a suspension, under the same lock as `suspend`. */
    async reactivate(tenantId: string, input: { actorId: string; reason: string }): Promise<'ok' | 'not_found' | 'not_suspended'> {
      return db.transaction(async (tx) => {
        const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        if (!org) return 'not_found' as const
        const [account] = await tx.select({ suspendedAt: tenantAccount.suspendedAt }).from(tenantAccount).where(eq(tenantAccount.organizationId, tenantId))
        if (!account?.suspendedAt) return 'not_suspended' as const
        await tx.update(tenantAccount).set({ suspendedAt: null, updatedAt: sql`now()` }).where(eq(tenantAccount.organizationId, tenantId))
        await tx.insert(tenantStatusEvent).values({ organizationId: tenantId, kind: 'reactivated', actorId: input.actorId, reason: input.reason })
        return 'ok' as const
      })
    },
  }
}

export type TenantAdminAdapter = ReturnType<typeof makeTenantAdmin>

/** SA-03: whether staff suspended the tenant. For routes that write outside the guarded business tables (API keys). */
export async function isTenantSuspended(db: Db, tenantId: string): Promise<boolean> {
  const [row] = await db.select({ suspendedAt: tenantAccount.suspendedAt }).from(tenantAccount).where(eq(tenantAccount.organizationId, tenantId))
  return Boolean(row?.suspendedAt)
}

/**
 * Whether an error is the suspension refusal (`23514`, constraint `tenant_suspended`), raised by Postgres for a write
 * of a suspended tenant. Looks through `cause`, because Drizzle and Better Auth wrap the pg error.
 */
export function isTenantSuspendedError(e: unknown): boolean {
  for (let err = e as { code?: unknown; constraint?: unknown; cause?: unknown } | undefined, depth = 0; err && depth < 5; depth++) {
    if (err.code === '23514' && err.constraint === 'tenant_suspended') return true
    err = err.cause as typeof err
  }
  return false
}
