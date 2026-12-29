import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { organization } from './auth-schema.ts'
import type { Db } from './index.ts'
import { service } from './scheduling-schema.ts'
import { isTenantSuspendedError } from './tenant-admin.ts'
import { withTenant } from './tenant.ts'

export interface ServicePriceRow {
  kind: 'fixed' | 'from' | 'free'
  amountCents: number | null
}

export interface NewServiceRow {
  name: string
  description: string | null
  category: string | null
  durationMin: number
  bufferBeforeMin: number
  bufferAfterMin: number
  price: ServicePriceRow | null
  hidden: boolean
}

export interface ServiceRow extends NewServiceRow {
  id: string
  archivedAt: Date | null
}

const toRow = (s: typeof service.$inferSelect): ServiceRow => ({
  id: s.id,
  name: s.name,
  description: s.description,
  category: s.category,
  durationMin: s.durationMin,
  bufferBeforeMin: s.bufferBeforeMin,
  bufferAfterMin: s.bufferAfterMin,
  price: s.priceKind ? { kind: s.priceKind, amountCents: s.priceCents } : null,
  hidden: s.hidden,
  archivedAt: s.archivedAt,
})

const priceColumns = (price: ServicePriceRow | null) => ({ priceKind: price?.kind ?? null, priceCents: price?.amountCents ?? null })

/** Postgres refuses every write of a suspended tenant (SA-03). */
async function unlessSuspended<T>(write: () => Promise<T>): Promise<T | 'suspended'> {
  try {
    return await write()
  } catch (e) {
    if (isTenantSuspendedError(e)) return 'suspended'
    throw e
  }
}

/** Driven adapter for the core `ServiceCatalog` port (NA-06; structurally typed: db does not import core). */
export function makeServiceRepository(db: Db) {
  return {
    async list(tenantId: string, includeArchived: boolean): Promise<ServiceRow[]> {
      const rows = await withTenant(db, tenantId, (tx) =>
        tx
          .select()
          .from(service)
          .where(and(eq(service.tenantId, tenantId), includeArchived ? undefined : isNull(service.archivedAt)))
          .orderBy(asc(service.name), asc(service.id)),
      )
      return rows.map(toRow)
    },

    async create(tenantId: string, { price, ...fields }: NewServiceRow): Promise<ServiceRow | 'suspended'> {
      return unlessSuspended(async () => {
        const [row] = await withTenant(db, tenantId, (tx) => tx.insert(service).values({ tenantId, ...fields, ...priceColumns(price) }).returning())
        return toRow(row!)
      })
    },

    async update(tenantId: string, id: string, { price, archived, ...fields }: Partial<NewServiceRow> & { archived?: boolean }): Promise<ServiceRow | 'not_found' | 'suspended'> {
      return unlessSuspended(() =>
        withTenant(db, tenantId, async (tx) => {
          // The lock the suspension guard takes, but before the service's row: a type change locks them in this order.
          await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('share')
          const [row] = await tx
            .update(service)
            .set({
              ...fields,
              ...(price === undefined ? {} : priceColumns(price)),
              // Archiving again keeps the first date.
              ...(archived === undefined ? {} : { archivedAt: archived ? sql`coalesce(${service.archivedAt}, now())` : null }),
            })
            .where(and(eq(service.tenantId, tenantId), eq(service.id, id)))
            .returning()
          return row ? toRow(row) : ('not_found' as const)
        }),
      )
    },
  }
}

export type ServiceRepositoryAdapter = ReturnType<typeof makeServiceRepository>
