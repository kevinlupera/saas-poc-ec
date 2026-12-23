// Integration test (SA-17): global providers, with their credentials sealed and their changes recorded. Needs the
// local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`).
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeProviderRegistry } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
// A stand-in cipher: enough to see that only sealed values reach the table.
const box = { seal: (plain: string) => `v1.${Buffer.from(plain).toString('base64url')}`, open: (sealed: string) => Buffer.from(sealed.slice(3), 'base64url').toString(), fingerprint: (plain: string) => createHash('sha256').update(plain).digest('hex') }
const registry = makeProviderRegistry(app, box)
const run = randomUUID().slice(0, 8)
const ids: string[] = []

// What the use case passes (core's `providerNeedsNewSecrets`, which this package does not import): the kind, the
// SMTP host or port.
const needsNewSecrets = (after: { kind: string; settings: Record<string, string> }) => (before: { kind: string; settings: Record<string, string> }) =>
  before.kind !== after.kind || before.settings.host !== after.settings.host || before.settings.port !== after.settings.port
const update = (id: string, input: Parameters<typeof registry.update>[1]) => registry.update(id, input, needsNewSecrets(input))

const smtp = (over: Record<string, unknown> = {}) => ({
  kind: 'smtp',
  channel: 'email' as const,
  name: `smtp-${run}`,
  settings: { host: 'localhost', port: '1025', from: 'a@b.test' },
  secrets: { user: 'mailer', password: 'super-secret-password' },
  priority: 9,
  enabled: false,
  actorId: 'staff-1',
  ...over,
})

before(async () => {
  await owner.connect()
})

after(async () => {
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM platform_provider_event WHERE provider_id = ANY($1)', [ids])
  await owner.query('DELETE FROM platform_provider WHERE id = ANY($1)', [ids])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('credentials are stored sealed, shown as hints, and opened only for sending', async () => {
  const created = await registry.create(smtp())
  ids.push(created.id)
  // Every staff role sees hints: none of a password, the last characters of a long key.
  assert.deepEqual([created.secretHints, created.updatedBy], [{ user: '•••', password: '•••' }, 'staff-1'])
  const keyed = await registry.create({ ...smtp({ name: `resend-${run}` }), kind: 'resend', settings: { from: 'a@b.test' }, secrets: { apiKey: 're_live_1234567890abcd' } })
  ids.push(keyed.id)
  assert.deepEqual(keyed.secretHints, { apiKey: '…abcd' })
  assert.ok(!JSON.stringify(created).includes('super-secret-password'))
  const [row] = (await owner.query('SELECT secrets FROM platform_provider WHERE id = $1', [created.id])).rows
  assert.ok(row.secrets.startsWith('v1.') && !row.secrets.includes('super-secret-password'))
  assert.deepEqual(((await registry.withSecrets(created.id)) as { secrets: Record<string, string> } | null)?.secrets, { user: 'mailer', password: 'super-secret-password' })
  assert.equal(await registry.withSecrets('nope'), null)
  // A value in clear never reaches the column.
  await assert.rejects(owner.query("UPDATE platform_provider SET secrets = '{\"password\":\"x\"}' WHERE id = $1", [created.id]))
})

test('a change keeps the credentials unless new ones come; a kind change needs them; every change is recorded once', async () => {
  const created = await registry.create(smtp({ name: `smtp2-${run}` }))
  ids.push(created.id)
  const { secrets: _, ...kept } = smtp({ name: `smtp2-${run}`, priority: 8, enabled: true })
  const changed = await update(created.id, kept)
  assert.ok(typeof changed === 'object')
  assert.deepEqual([changed.priority, changed.enabled, changed.secretHints.password], [8, true, '•••'])
  assert.deepEqual(((await registry.withSecrets(created.id)) as { secrets: Record<string, string> } | null)?.secrets.password, 'super-secret-password')
  // The same again: nothing changes, nothing is recorded.
  await update(created.id, kept)
  assert.equal(await update(created.id, { ...kept, kind: 'resend', settings: { from: 'a@b.test' } }), 'secrets_required')
  // Another server would get the stored password on the next send or test: it needs the credentials again.
  for (const settings of [{ ...kept.settings, host: 'evil.test' }, { ...kept.settings, port: '2525' }]) {
    assert.equal(await update(created.id, { ...kept, settings }), 'secrets_required')
  }
  assert.equal(await update(randomUUID(), kept), 'not_found')
  const history = await registry.history(created.id)
  assert.ok(Array.isArray(history))
  assert.deepEqual(history.map((h) => h.summary), ['Cambios: prioridad 9 → 8, activado', 'Creado (smtp, prioridad 9, inactivo)'])
  assert.ok(!JSON.stringify(history).includes('super-secret'))
  await assert.rejects(owner.query("UPDATE platform_provider_event SET summary = 'x' WHERE provider_id = $1", [created.id]))
})

test('the enabled providers of a channel, in order, decrypted', async () => {
  const second = await registry.create(smtp({ name: `b-${run}`, priority: 7, enabled: true }))
  const first = await registry.create(smtp({ name: `a-${run}`, priority: 6, enabled: true }))
  const off = await registry.create(smtp({ name: `c-${run}`, priority: 5, enabled: false }))
  ids.push(second.id, first.id, off.id)
  const mine = (await registry.channelWithSecrets('email')).enabled.filter((p) => p.name.endsWith(run))
  assert.deepEqual(mine.map((p) => p.name).slice(0, 2), [`a-${run}`, `b-${run}`])
  assert.ok(!mine.some((p) => p.name === `c-${run}`))
  assert.equal(mine[0]!.secrets.password, 'super-secret-password')
})

test('a provider sealed with another key is skipped and reported, not the end of the run', async () => {
  const bad = await registry.create(smtp({ name: `0-bad-${run}`, priority: 1, enabled: true }))
  ids.push(bad.id)
  await owner.query("UPDATE platform_provider SET secrets = 'v1.not-sealed-with-this-key' WHERE id = $1", [bad.id])
  const unreadable: string[] = []
  // Only this test's row counts: rows left by earlier runs of this test are unreadable too.
  const strict = makeProviderRegistry(app, { ...box, open: (s: string) => (s === 'v1.not-sealed-with-this-key' ? (() => { throw new Error('auth tag') })() : box.open(s)) }, (id) => void (id === bad.id && unreadable.push(id)))
  const names = (await strict.channelWithSecrets('email')).enabled.map((p) => p.name)
  assert.ok(!names.includes(`0-bad-${run}`))
  assert.deepEqual(unreadable, [bad.id])
  assert.equal(await strict.withSecrets(bad.id), 'unreadable')
  assert.deepEqual(unreadable, [bad.id, bad.id])
  await owner.query('UPDATE platform_provider SET enabled = false WHERE id = $1', [bad.id])
  // Turned off, it is on standby for pinned messages, still skipped while unreadable.
  assert.ok(!(await strict.channelWithSecrets('email')).disabled.some((p) => p.id === bad.id))
  assert.deepEqual(unreadable, [bad.id, bad.id, bad.id])
  // Readable again (credentials entered again): on standby while off, never in the chain.
  await update(bad.id, { ...smtp({ name: `0-bad-${run}`, priority: 1, enabled: false }) })
  const view = await strict.channelWithSecrets('email')
  assert.deepEqual([view.disabled.some((p) => p.id === bad.id), view.enabled.some((p) => p.id === bad.id)], [true, false])
})

test('the credentials version changes with the settings or the credentials, not with the name or the order', async () => {
  const p = await registry.create(smtp({ name: `ver-${run}` }))
  ids.push(p.id)
  const version = async () => ((await registry.withSecrets(p.id)) as { credentialsVersion: string }).credentialsVersion
  const v1 = await version()
  const { secrets: _, ...kept } = smtp({ name: `ver2-${run}`, priority: 9 })
  await update(p.id, kept)
  assert.equal(await version(), v1)
  // The same credentials entered again, or another sender address: the same account, the same version.
  await update(p.id, { ...kept, settings: { ...kept.settings, from: 'other@b.test' }, secrets: smtp().secrets })
  assert.equal(await version(), v1)
  const moved = { ...kept, settings: { host: 'mail.other.test', port: '587', from: 'a@b.test' } }
  // Another server needs the credentials again: the same ones, entered again.
  await update(p.id, { ...moved, secrets: smtp().secrets })
  const v2 = await version()
  assert.notEqual(v2, v1)
  await update(p.id, { ...moved, secrets: { user: 'other', password: 'another-password' } })
  assert.notEqual(await version(), v2)
})
