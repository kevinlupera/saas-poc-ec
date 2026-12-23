import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { defaultMessage, defaultMessageEvent } from './platform-schema.ts'

type Kind = 'confirmation' | 'reminder' | 'cancellation' | 'rescheduled'
type Locale = 'es' | 'en'

/** Mirrors `StoredDefaultMessage` in @saas/core (db does not depend on core). */
export interface DefaultMessageRow {
  kind: Kind
  locale: Locale
  subject: string
  body: string
  updatedAt: Date
  updatedBy: string
}

const columns = {
  kind: defaultMessage.kind,
  locale: defaultMessage.locale,
  subject: defaultMessage.subject,
  body: defaultMessage.body,
  updatedAt: defaultMessage.updatedAt,
  updatedBy: sql<string>`coalesce(${user.email}, ${defaultMessage.updatedBy})`,
}

/** Driven adapter for the core `DefaultMessages` port (SA-15). Platform tables only, so it uses the bare `db`. */
export function makeDefaultMessages(db: Db) {
  const one = async (q: Pick<Db, 'select'>, kind: Kind, locale: Locale) =>
    (await q.select(columns).from(defaultMessage).leftJoin(user, eq(user.id, defaultMessage.updatedBy)).where(and(eq(defaultMessage.kind, kind), eq(defaultMessage.locale, locale))))[0]!

  return {
    async list(): Promise<DefaultMessageRow[]> {
      return db.select(columns).from(defaultMessage).leftJoin(user, eq(user.id, defaultMessage.updatedBy)).orderBy(asc(defaultMessage.kind), desc(defaultMessage.locale))
    },

    /** One transaction: the new text and its audit row. Every kind and language is seeded, so there is always a row. */
    async update(input: { kind: Kind; locale: Locale; subject: string; body: string; actorId: string }): Promise<DefaultMessageRow> {
      return db.transaction(async (tx) => {
        const values = { subject: input.subject, body: input.body, updatedBy: input.actorId, updatedAt: sql`clock_timestamp()` }
        await tx
          .insert(defaultMessage)
          .values({ kind: input.kind, locale: input.locale, ...values })
          .onConflictDoUpdate({ target: [defaultMessage.kind, defaultMessage.locale], set: values })
        await tx.insert(defaultMessageEvent).values({ kind: input.kind, locale: input.locale, subject: input.subject, body: input.body, actorId: input.actorId })
        return one(tx, input.kind, input.locale)
      })
    },

    async history(kind: Kind, locale: Locale): Promise<{ subject: string; body: string; actor: string; at: Date }[]> {
      return db
        .select({
          subject: defaultMessageEvent.subject,
          body: defaultMessageEvent.body,
          actor: sql<string>`coalesce(${user.email}, ${defaultMessageEvent.actorId})`,
          at: defaultMessageEvent.at,
        })
        .from(defaultMessageEvent)
        .leftJoin(user, eq(user.id, defaultMessageEvent.actorId))
        .where(and(eq(defaultMessageEvent.kind, kind), eq(defaultMessageEvent.locale, locale)))
        .orderBy(desc(defaultMessageEvent.at))
    },
  }
}

export type DefaultMessagesAdapter = ReturnType<typeof makeDefaultMessages>
