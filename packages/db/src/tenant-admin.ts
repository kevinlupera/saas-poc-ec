import { and, asc, count, desc, eq, exists, ilike, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm'
import { member, organization, user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { plan, planVersion, tenantAccount, tenantSubscription } from './platform-schema.ts'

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

/**
 * Driven adapter for the core `TenantAdmin` port (structurally typed: db does not import core). Reads Better Auth's
 * organization, member and user tables and the platform tables; never a business table, so it uses the bare `db`.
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
            items: rows.map((r) => ({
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
            })),
            page: filter.page,
            pageSize: filter.pageSize,
            total: counted?.total ?? 0,
            verticals: verticals.map((v) => v.vertical!),
          }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
    },
  }
}

export type TenantAdminAdapter = ReturnType<typeof makeTenantAdmin>
