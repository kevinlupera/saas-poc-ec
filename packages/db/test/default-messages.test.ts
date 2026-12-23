// Integration test (SA-15): the platform's default messages in Spanish and English, and the audit of each change.
// Needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db
// db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createDb, makeDefaultMessages } from '../src/index.ts'

const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'
const app = createDb(APP_URL)
const messages = makeDefaultMessages(app)

after(async () => {
  await app.$client.end()
})

test('every kind has a default in Spanish and English, each with every variable it needs', async () => {
  const list = await messages.list()
  for (const kind of ['confirmation', 'reminder', 'cancellation', 'rescheduled']) {
    for (const locale of ['es', 'en']) {
      const m = list.find((x) => x.kind === kind && x.locale === locale)
      assert.ok(m, `${kind} ${locale}`)
      for (const variable of ['{cliente}', '{servicio}', '{fecha}', '{hora}']) assert.ok(m.body.includes(variable), `${kind} ${locale} ${variable}`)
      // {link_gestion} manages that one appointment: a cancelled one has nothing left to manage, so its text has none.
      assert.equal(m.body.includes('{link_gestion}'), kind !== 'cancellation', `${kind} ${locale} {link_gestion}`)
    }
  }
})

test('a change keeps the row and adds an audit row; the audit is append-only; checks hold in Postgres', async () => {
  const before = (await messages.list()).find((m) => m.kind === 'cancellation' && m.locale === 'en')!
  const changed = await messages.update({ kind: 'cancellation', locale: 'en', subject: 'Cancelled', body: 'Hi {cliente}, cancelled.', actorId: 'staff-1' })
  assert.deepEqual([changed.subject, changed.body, changed.updatedBy], ['Cancelled', 'Hi {cliente}, cancelled.', 'staff-1'])
  // Put back, so the shared database keeps its seeded text.
  await messages.update({ kind: 'cancellation', locale: 'en', subject: before.subject, body: before.body, actorId: 'staff-1' })
  const history = await messages.history('cancellation', 'en')
  assert.deepEqual(history.slice(0, 2).map((h) => h.subject), [before.subject, 'Cancelled'])
  assert.equal(history.at(-1)?.actor, 'migration')
  await assert.rejects(app.$client.query("UPDATE default_message_event SET body = 'x' WHERE kind = 'cancellation'"))
  await assert.rejects(app.$client.query("DELETE FROM default_message_event WHERE kind = 'cancellation'"))
  await assert.rejects(app.$client.query("INSERT INTO default_message (kind, locale, subject, body, updated_by) VALUES ('birthday', 'es', 's', 'b', 'x')"))
  await assert.rejects(app.$client.query("INSERT INTO default_message (kind, locale, subject, body, updated_by) VALUES ('reminder', 'fr', 's', 'b', 'x')"))
})
