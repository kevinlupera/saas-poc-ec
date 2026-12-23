import { and, asc, eq, sql } from 'drizzle-orm'
import { organization, user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { module, planVersion, tenantModule, tenantModuleEvent, tenantSubscription } from './platform-schema.ts'

/** Mirrors `Module` in @saas/core (db does not depend on core). */
export interface ModuleRow {
  key: string
  name: string
  description: string
  stage: 'general' | 'beta' | 'disabled'
}

export interface ModuleOverrideRow {
  enabled: boolean
  reason: string
  /** The staff member's email, or their id if the user is gone. */
  actor: string
  at: Date
}

export interface TenantModuleInputsRow {
  modules: ModuleRow[]
  overrides: Map<string, ModuleOverrideRow>
  /** Modules of the tenant's plan version; null when it has no plan yet. */
  planModules: string[] | null
}

const moduleColumns = { key: module.key, name: module.name, description: module.description, stage: module.stage }

/** SQLSTATE of a pg error, also when Drizzle wraps it in `cause`. */
const sqlState = (e: unknown): string | undefined => {
  const err = e as { code?: unknown; cause?: { code?: unknown } }
  const code = err?.cause?.code ?? err?.code
  return typeof code === 'string' ? code : undefined
}

/** Driven adapter for the core `ModuleCatalog` port (SA-14). Platform tables: no tenant transaction. */
export function makeModuleCatalog(db: Db) {
  return {
    async list(): Promise<ModuleRow[]> {
      return db.select(moduleColumns).from(module).orderBy(asc(module.key))
    },

    async create(input: ModuleRow & { actorId: string }): Promise<ModuleRow | 'key_taken'> {
      try {
        const [row] = await db
          .insert(module)
          .values({ key: input.key, name: input.name, description: input.description, stage: input.stage, updatedBy: input.actorId })
          .returning(moduleColumns)
        return row!
      } catch (e) {
        if (sqlState(e) === '23505') return 'key_taken'
        throw e
      }
    },

    /** Only the fields given change; a missing one keeps the stored value. */
    async update(key: string, input: Partial<Omit<ModuleRow, 'key'>> & { actorId: string }): Promise<ModuleRow | 'not_found'> {
      const [row] = await db
        .update(module)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.stage === undefined ? {} : { stage: input.stage }),
          updatedBy: input.actorId,
          updatedAt: sql`now()`,
        })
        .where(eq(module.key, key))
        .returning(moduleColumns)
      return row ?? 'not_found'
    },

    /** One consistent snapshot: the catalog, the tenant's overrides and its plan's modules. */
    async forTenant(tenantId: string): Promise<TenantModuleInputsRow | 'tenant_not_found'> {
      return db.transaction(
        async (tx) => {
          const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId))
          if (!org) return 'tenant_not_found' as const
          const modules = await tx.select(moduleColumns).from(module).orderBy(asc(module.key))
          const overrides = await tx
            .select({
              key: tenantModule.moduleKey,
              enabled: tenantModule.enabled,
              reason: tenantModule.reason,
              actor: sql<string>`coalesce(${user.email}, ${tenantModule.actorId})`,
              at: tenantModule.at,
            })
            .from(tenantModule)
            .leftJoin(user, eq(user.id, tenantModule.actorId))
            .where(eq(tenantModule.organizationId, tenantId))
          const [sub] = await tx
            .select({ modules: planVersion.modules })
            .from(tenantSubscription)
            .innerJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
            .where(eq(tenantSubscription.organizationId, tenantId))
          return {
            modules,
            overrides: new Map(overrides.map(({ key, ...o }) => [key, o])),
            planModules: sub ? sub.modules : null,
          }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
    },

    /** Sets or removes (`enabled` null) the override, with an audit row, in one transaction. */
    async setOverride(tenantId: string, key: string, input: { enabled: boolean | null; actorId: string; reason: string }): Promise<'ok' | 'module_not_found' | 'tenant_not_found'> {
      return db.transaction(async (tx) => {
        // Serializes changes to one tenant's platform state, like suspension and plan changes.
        const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        if (!org) return 'tenant_not_found'
        const [mod] = await tx.select({ key: module.key }).from(module).where(eq(module.key, key)).for('share')
        if (!mod) return 'module_not_found'
        if (input.enabled === null) {
          const removed = await tx
            .delete(tenantModule)
            .where(and(eq(tenantModule.organizationId, tenantId), eq(tenantModule.moduleKey, key)))
            .returning({ key: tenantModule.moduleKey })
          // Nothing to remove: no change, so no audit row.
          if (!removed.length) return 'ok'
        } else {
          const values = { enabled: input.enabled, actorId: input.actorId, reason: input.reason, at: sql`clock_timestamp()` }
          await tx
            .insert(tenantModule)
            .values({ organizationId: tenantId, moduleKey: key, ...values })
            .onConflictDoUpdate({ target: [tenantModule.organizationId, tenantModule.moduleKey], set: values })
        }
        await tx.insert(tenantModuleEvent).values({ organizationId: tenantId, moduleKey: key, enabled: input.enabled, actorId: input.actorId, reason: input.reason })
        return 'ok'
      })
    },
  }
}

export type ModuleCatalogAdapter = ReturnType<typeof makeModuleCatalog>
