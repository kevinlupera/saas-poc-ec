import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { platformProvider, platformProviderEvent } from './platform-schema.ts'

type Channel = 'email' | 'whatsapp' | 'sms' | 'storage'

/** Mirrors `ProviderInput` in @saas/core (db does not depend on core). */
export interface ProviderInputRow {
  kind: string
  channel: Channel
  name: string
  settings: Record<string, string>
  secrets?: Record<string, string>
  priority: number
  enabled: boolean
  actorId: string
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
/**
 * Only long keys and tokens get their last characters, to tell two apart; a password or a short value gets none, as
 * every staff role sees the hints.
 */
const HINTED = new Set(['apiKey', 'accessToken', 'authToken', 'accessKeyId'])
const hint = (key: string, secret: string) => (HINTED.has(key) && secret.length >= 16 ? `…${secret.slice(-4)}` : '•••')
/** jsonb keeps keys in its own order: compare settings by content. */
const canonical = (o: Record<string, string>) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
const hintsOf = (secrets: Record<string, string>) => Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, hint(k, v)]))

/**
 * Driven adapter for the core `ProviderRegistry` port (SA-17). `box` seals the credentials before they are stored and
 * opens them only for the sending code; the rows hold the sealed value and hints.
 */
export function makeProviderRegistry<K extends string = string>(
  db: Db,
  box: { seal(plain: string): string; open(sealed: string): string; fingerprint(plain: string): string },
  /** Told when a stored provider cannot be opened (another key): it is skipped, never the cause of a failed run. */
  onUnreadable: (providerId: string) => void = () => {},
) {
  const view = {
    id: platformProvider.id,
    // Typed as core's kinds: core checks the kind before storing, and it is read back as stored.
    kind: sql<K>`${platformProvider.kind}`,
    channel: platformProvider.channel,
    name: platformProvider.name,
    settings: platformProvider.settings,
    secretHints: platformProvider.secretHints,
    priority: platformProvider.priority,
    enabled: platformProvider.enabled,
    updatedAt: platformProvider.updatedAt,
    updatedBy: sql<string>`coalesce(${user.email}, ${platformProvider.updatedBy})`,
  }
  const one = async (q: Pick<Db, 'select'>, id: string) => {
    const [row] = await q.select(view).from(platformProvider).leftJoin(user, eq(user.id, platformProvider.updatedBy)).where(eq(platformProvider.id, id))
    return row!
  }
  const opened = (row: { id: string; kind: string; channel: Channel; name: string; settings: Record<string, string>; secrets: string }) => {
    const secrets = JSON.parse(box.open(row.secrets)) as Record<string, string>
    // What identifies the account or server: every setting but the sender address, and the credentials. Re-entering
    // the same credentials, or a new sender address, keeps the version, so messages pinned to it still go out.
    const { from: _, ...identifying } = row.settings
    return {
      id: row.id,
      kind: row.kind as K,
      channel: row.channel,
      name: row.name,
      settings: row.settings,
      secrets,
      credentialsVersion: box.fingerprint(`${row.kind}\n${canonical(identifying)}\n${canonical(secrets)}`).slice(0, 12),
    }
  }
  const full = { id: platformProvider.id, kind: platformProvider.kind, channel: platformProvider.channel, name: platformProvider.name, settings: platformProvider.settings, secrets: platformProvider.secrets }
  /** Every readable provider of a channel, in order, split by whether it is on: one query, so one consistent view. */
  const readable = async (channel: Channel) => {
    const rows = await db
      .select({ ...full, enabled: platformProvider.enabled })
      .from(platformProvider)
      .where(eq(platformProvider.channel, channel))
      .orderBy(asc(platformProvider.priority), asc(platformProvider.name), asc(platformProvider.id))
    const out = { enabled: [] as ReturnType<typeof opened>[], disabled: [] as ReturnType<typeof opened>[] }
    for (const row of rows) {
      try {
        out[row.enabled ? 'enabled' : 'disabled'].push(opened(row))
      } catch {
        onUnreadable(row.id)
      }
    }
    return out
  }

  return {
    async list() {
      return db
        .select(view)
        .from(platformProvider)
        .leftJoin(user, eq(user.id, platformProvider.updatedBy))
        // The same order the sending code uses, so the console shows the real primary.
        .orderBy(asc(platformProvider.channel), asc(platformProvider.priority), asc(platformProvider.name), asc(platformProvider.id))
    },

    async create(input: ProviderInputRow & { secrets: Record<string, string> }) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(platformProvider)
          .values({
            kind: input.kind,
            channel: input.channel,
            name: input.name,
            settings: input.settings,
            secrets: box.seal(JSON.stringify(input.secrets)),
            secretHints: hintsOf(input.secrets),
            priority: input.priority,
            enabled: input.enabled,
            updatedBy: input.actorId,
          })
          .returning({ id: platformProvider.id })
        await tx.insert(platformProviderEvent).values({ providerId: row!.id, actorId: input.actorId, summary: `Creado (${input.kind}, prioridad ${input.priority}, ${input.enabled ? 'activo' : 'inactivo'})` })
        return one(tx, row!.id)
      })
    },

    /**
     * `needsNewSecrets` (core's `providerNeedsNewSecrets`) is asked under the row lock, against the stored kind and
     * settings: without new secrets, a change it names is refused with `'secrets_required'`.
     */
    async update(id: string, input: ProviderInputRow, needsNewSecrets: (before: { kind: string; settings: Record<string, string> }) => boolean) {
      if (!isUuid(id)) return 'not_found' as const
      return db.transaction(async (tx) => {
        const [before] = await tx.select().from(platformProvider).where(eq(platformProvider.id, id)).for('update')
        if (!before) return 'not_found' as const
        if (!input.secrets && needsNewSecrets(before)) return 'secrets_required' as const
        const changes: string[] = []
        if (input.kind !== before.kind) changes.push(`tipo ${before.kind} → ${input.kind}`)
        if (input.name !== before.name) changes.push('nombre')
        if (canonical(input.settings) !== canonical(before.settings)) changes.push('ajustes')
        if (input.secrets) changes.push('credenciales')
        if (input.priority !== before.priority) changes.push(`prioridad ${before.priority} → ${input.priority}`)
        if (input.enabled !== before.enabled) changes.push(input.enabled ? 'activado' : 'desactivado')
        // Nothing changed: nothing is recorded.
        if (!changes.length) return one(tx, id)
        await tx
          .update(platformProvider)
          .set({
            kind: input.kind,
            channel: input.channel,
            name: input.name,
            settings: input.settings,
            ...(input.secrets ? { secrets: box.seal(JSON.stringify(input.secrets)), secretHints: hintsOf(input.secrets) } : {}),
            priority: input.priority,
            enabled: input.enabled,
            updatedBy: input.actorId,
            updatedAt: sql`now()`,
          })
          .where(eq(platformProvider.id, id))
        await tx.insert(platformProviderEvent).values({ providerId: id, actorId: input.actorId, summary: `Cambios: ${changes.join(', ')}` })
        return one(tx, id)
      })
    },

    async history(id: string) {
      if (!isUuid(id)) return 'not_found' as const
      const [exists] = await db.select({ id: platformProvider.id }).from(platformProvider).where(eq(platformProvider.id, id))
      if (!exists) return 'not_found' as const
      return db
        .select({ at: platformProviderEvent.at, actor: sql<string>`coalesce(${user.email}, ${platformProviderEvent.actorId})`, summary: platformProviderEvent.summary })
        .from(platformProviderEvent)
        .leftJoin(user, eq(user.id, platformProviderEvent.actorId))
        .where(eq(platformProviderEvent.providerId, id))
        .orderBy(desc(platformProviderEvent.at), desc(platformProviderEvent.id))
    },

    async withSecrets(id: string) {
      if (!isUuid(id)) return null
      const [row] = await db.select(full).from(platformProvider).where(eq(platformProvider.id, id))
      if (!row) return null
      try {
        return opened(row)
      } catch {
        onUnreadable(row.id)
        return 'unreadable' as const
      }
    },

    /**
     * The sending view of a channel, decrypted: the enabled providers in order, and the turned-off ones, only for
     * messages already pinned to one of them.
     */
    async channelWithSecrets(channel: Channel) {
      return readable(channel)
    },
  }
}

export type ProviderRegistryAdapter = ReturnType<typeof makeProviderRegistry>
