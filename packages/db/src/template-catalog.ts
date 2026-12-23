import { asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { tenantAccount, verticalTemplate, verticalTemplateVersion } from './platform-schema.ts'
import type { Tx } from './tenant.ts'

/**
 * Mirrors `TemplateContent` in @saas/core, which checks it before it is stored (db does not depend on core). Read
 * back as stored: versions never change.
 */
export type TemplateContentRow = Record<string, unknown>

export interface TemplateRow<C = TemplateContentRow> {
  id: string
  key: string
  name: string
  current: { id: string; version: number; content: C; createdAt: Date }
  businesses: { current: number; outdated: number }
}

export interface TemplateDetailRow<C = TemplateContentRow> extends TemplateRow<C> {
  versions: { id: string; version: number; createdAt: Date; actor: string }[]
}

/** SQLSTATE of a pg error, also when Drizzle wraps it in `cause`. */
const sqlState = (e: unknown): string | undefined => {
  const err = e as { code?: unknown; cause?: { code?: unknown } }
  const code = err?.cause?.code ?? err?.code
  return typeof code === 'string' ? code : undefined
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/** Templates with their current version and how many businesses were created from it or from an older one. */
async function loadTemplates<C>(q: Db | Tx, templateId?: string): Promise<TemplateRow<C>[]> {
  const rows = await q
    .select({
      id: verticalTemplate.id,
      key: verticalTemplate.key,
      name: verticalTemplate.name,
      versionId: verticalTemplateVersion.id,
      version: verticalTemplateVersion.version,
      content: verticalTemplateVersion.content,
      createdAt: verticalTemplateVersion.createdAt,
    })
    .from(verticalTemplate)
    .innerJoin(verticalTemplateVersion, eq(verticalTemplateVersion.id, verticalTemplate.currentVersionId))
    .where(templateId ? eq(verticalTemplate.id, templateId) : undefined)
    .orderBy(asc(verticalTemplate.key))
  if (!rows.length) return []
  // Counted per version and compared with the version read above, like plans.
  const counts = await q
    .select({ templateId: verticalTemplateVersion.templateId, versionId: tenantAccount.templateVersionId, n: sql<number>`count(*)::int` })
    .from(tenantAccount)
    .innerJoin(verticalTemplateVersion, eq(verticalTemplateVersion.id, tenantAccount.templateVersionId))
    .where(inArray(verticalTemplateVersion.templateId, rows.map((r) => r.id)))
    .groupBy(verticalTemplateVersion.templateId, tenantAccount.templateVersionId)
  return rows.map(({ id, key, name, versionId, version, content, createdAt }) => {
    const mine = counts.filter((c) => c.templateId === id)
    const current = mine.find((c) => c.versionId === versionId)?.n ?? 0
    const outdated = mine.filter((c) => c.versionId !== versionId).reduce((sum, c) => sum + c.n, 0)
    return { id, key, name, current: { id: versionId, version, content: content as C, createdAt }, businesses: { current, outdated } }
  })
}

/**
 * Driven adapter for the core `TemplateCatalog` port (SA-13). Platform tables only, so it uses the bare `db`.
 * `C` is the content type: the caller (core) checks content before it is stored, and it is read back as stored.
 */
export function makeTemplateCatalog<C = TemplateContentRow>(db: Db) {
  return {
    list: () => loadTemplates<C>(db),

    async get(templateId: string): Promise<TemplateDetailRow<C> | 'not_found'> {
      if (!isUuid(templateId)) return 'not_found'
      return db.transaction(
        async (tx) => {
          const [template] = await loadTemplates<C>(tx, templateId)
          if (!template) return 'not_found' as const
          const versions = await tx
            .select({
              id: verticalTemplateVersion.id,
              version: verticalTemplateVersion.version,
              createdAt: verticalTemplateVersion.createdAt,
              actor: sql<string>`coalesce(${user.email}, ${verticalTemplateVersion.createdBy})`,
            })
            .from(verticalTemplateVersion)
            .leftJoin(user, eq(user.id, verticalTemplateVersion.createdBy))
            .where(eq(verticalTemplateVersion.templateId, templateId))
            .orderBy(desc(verticalTemplateVersion.version))
          return { ...template, versions }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
    },

    async create(input: { key: string; name: string; content: C; actorId: string }): Promise<TemplateRow<C> | 'key_taken'> {
      try {
        return await db.transaction(async (tx) => {
          const [created] = await tx.insert(verticalTemplate).values({ key: input.key, name: input.name }).returning({ id: verticalTemplate.id })
          const [v] = await tx
            .insert(verticalTemplateVersion)
            .values({ templateId: created!.id, version: 1, content: input.content, createdBy: input.actorId })
            .returning({ id: verticalTemplateVersion.id })
          await tx.update(verticalTemplate).set({ currentVersionId: v!.id }).where(eq(verticalTemplate.id, created!.id))
          return (await loadTemplates<C>(tx, created!.id))[0]!
        })
      } catch (e) {
        if (sqlState(e) === '23505') return 'key_taken'
        throw e
      }
    },

    /** `stale` when the current version is no longer `baseVersionId`: another edit was published since it was opened. */
    async publishVersion(templateId: string, input: { name: string; content: C; baseVersionId: string; actorId: string }): Promise<TemplateRow<C> | 'not_found' | 'stale'> {
      if (!isUuid(templateId)) return 'not_found'
      return db.transaction(async (tx) => {
        // Locked: of two edits from the same version, the second sees the first's version and is refused, instead of
        // silently replacing its content.
        const [locked] = await tx
          .select({ id: verticalTemplate.id, currentVersionId: verticalTemplate.currentVersionId })
          .from(verticalTemplate)
          .where(eq(verticalTemplate.id, templateId))
          .for('update')
        if (!locked) return 'not_found' as const
        if (locked.currentVersionId !== input.baseVersionId) return 'stale' as const
        const [last] = await tx
          .select({ version: verticalTemplateVersion.version })
          .from(verticalTemplateVersion)
          .where(eq(verticalTemplateVersion.templateId, templateId))
          .orderBy(desc(verticalTemplateVersion.version))
          .limit(1)
        const [v] = await tx
          .insert(verticalTemplateVersion)
          .values({ templateId, version: (last?.version ?? 0) + 1, content: input.content, createdBy: input.actorId })
          .returning({ id: verticalTemplateVersion.id })
        await tx.update(verticalTemplate).set({ name: input.name, currentVersionId: v!.id, updatedAt: sql`now()` }).where(eq(verticalTemplate.id, templateId))
        return (await loadTemplates<C>(tx, templateId))[0]!
      })
    },
  }
}

export type TemplateCatalogAdapter = ReturnType<typeof makeTemplateCatalog>
