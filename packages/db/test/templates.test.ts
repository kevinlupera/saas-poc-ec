// Integration test (SA-13): vertical templates and their immutable versions; a business keeps the version it was
// created from. Needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`,
// `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeTemplateCatalog } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const catalog = makeTemplateCatalog(app)
const orgs: string[] = []
const templateIds: string[] = []
const content = (service: string) => ({ terminology: {}, services: [{ name: service, durationMin: 30, priceCents: null }], fields: [], policies: {}, modules: [], messages: {} })

before(async () => {
  await owner.connect()
})

after(async () => {
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM tenant_account WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM vertical_template WHERE id = ANY($1)', [templateIds])
  await owner.query('DELETE FROM vertical_template_version WHERE template_id = ANY($1)', [templateIds])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [orgs])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('the MVP launches with barbería and consultorio, each from a version 1 seeded by the migration', async () => {
  const list = await catalog.list()
  for (const key of ['barberia', 'consultorio']) {
    const t = list.find((x) => x.key === key)
    assert.ok(t, key)
    // Staff may have published newer versions on this database: version 1 stays, as the migration wrote it.
    const detail = await catalog.get(t.id)
    assert.ok(detail !== 'not_found')
    assert.deepEqual(detail.versions.at(-1)?.version, 1)
    assert.equal(detail.versions.at(-1)?.actor, 'migration')
  }
})

test('create, a taken key, publish versions; a business keeps the version it was created from', async () => {
  const key = `t-${randomUUID().slice(0, 8)}`
  const created = await catalog.create({ key, name: 'Spa', content: content('Masaje'), actorId: 'staff-1' })
  assert.ok(created !== 'key_taken')
  templateIds.push(created.id)
  assert.equal(created.current.version, 1)
  assert.equal(await catalog.create({ key, name: 'Otro', content: content('x'), actorId: 's' }), 'key_taken')

  // A business created from version 1.
  const org = `org-${randomUUID()}`
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $2, $3, now())', [org, 'Spa Ana', org])
  orgs.push(org)
  await owner.query('INSERT INTO tenant_account (organization_id, vertical, template_version_id) VALUES ($1, $2, $3)', [org, key, created.current.id])

  const v2 = await catalog.publishVersion(created.id, { name: 'Spa y estética', content: content('Facial'), baseVersionId: created.current.id, actorId: 'staff-2' })
  assert.ok(v2 !== 'not_found')
  assert.equal(v2.current.version, 2)
  assert.equal(v2.name, 'Spa y estética')
  assert.deepEqual(v2.businesses, { current: 0, outdated: 1 })
  const { rows } = await owner.query('SELECT template_version_id FROM tenant_account WHERE organization_id = $1', [org])
  assert.equal(rows[0].template_version_id, created.current.id)

  const detail = await catalog.get(created.id)
  assert.ok(detail !== 'not_found')
  assert.deepEqual(
    detail.versions.map((v) => [v.version, v.actor]),
    [
      [2, 'staff-2'],
      [1, 'staff-1'],
    ],
  )
  assert.deepEqual((detail.current.content.services as { name: string }[])[0]!.name, 'Facial')
})

test('versions are immutable, and unknown ids are reported', async () => {
  const created = await catalog.create({ key: `t-${randomUUID().slice(0, 8)}`, name: 'X', content: content('A'), actorId: 's' })
  assert.ok(created !== 'key_taken')
  templateIds.push(created.id)
  await assert.rejects(app.$client.query("UPDATE vertical_template_version SET content = '{}' WHERE id = $1", [created.current.id]))
  await assert.rejects(app.$client.query('DELETE FROM vertical_template_version WHERE id = $1', [created.current.id]))
  await assert.rejects(app.$client.query("INSERT INTO vertical_template_version (template_id, version, created_by, content) VALUES ($1, 9, 's', '[]')", [created.id]))
  assert.equal(await catalog.get('nope'), 'not_found')
  assert.equal(await catalog.get(randomUUID()), 'not_found')
  assert.equal(await catalog.publishVersion(randomUUID(), { name: 'x', content: content('A'), baseVersionId: randomUUID(), actorId: 's' }), 'not_found')
})

test('two edits published at once from the same version: one becomes version 2, the other is refused as stale', async () => {
  const created = await catalog.create({ key: `t-${randomUUID().slice(0, 8)}`, name: 'X', content: content('A'), actorId: 's' })
  assert.ok(created !== 'key_taken')
  templateIds.push(created.id)
  const results = await Promise.all([1, 2].map((n) => catalog.publishVersion(created.id, { name: 'X', content: content(`S${n}`), baseVersionId: created.current.id, actorId: 's' })))
  assert.deepEqual(results.map((r) => (typeof r === 'string' ? r : r.current.version)).sort(), [2, 'stale'].sort())
  // From the new current version it publishes.
  const current = results.find((r) => typeof r !== 'string')!
  assert.ok(typeof current !== 'string')
  const v3 = await catalog.publishVersion(created.id, { name: 'X', content: content('S3'), baseVersionId: current.current.id, actorId: 's' })
  assert.ok(typeof v3 !== 'string' && v3.current.version === 3)
})
