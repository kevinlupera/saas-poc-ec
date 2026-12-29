// Integration test (NA-06): the service catalog. Needs the local Postgres (`docker compose up -d`,
// `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeServiceRepository, schema, withTenant, type NewServiceRow, type ServiceRow } from '../src/index.ts'
import { cleanupTenants } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const [A, B, SUSPENDED] = ['a', 'b', 's'].map((k) => `svc-${k}-${randomUUID()}`) as [string, string, string]
const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const services = makeServiceRepository(app)
const input: NewServiceRow = { name: 'Corte', description: 'Con tijera', category: 'Pelo', durationMin: 30, bufferBeforeMin: 5, bufferAfterMin: 10, price: { kind: 'from', amountCents: 800 }, hidden: true }

const create = async (tenantId: string, over: Partial<NewServiceRow> = {}): Promise<ServiceRow> => {
  const created = await services.create(tenantId, { ...input, ...over })
  if (created === 'suspended') throw new Error(created)
  return created
}

before(async () => {
  await owner.connect()
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())', [SUSPENDED])
  await owner.query('INSERT INTO tenant_account (organization_id) VALUES ($1)', [SUSPENDED])
})

after(async () => {
  await cleanupTenants(owner, [A, B, SUSPENDED])
  await owner.query('DELETE FROM tenant_account WHERE organization_id = $1', [SUSPENDED])
  await owner.query('DELETE FROM organization WHERE id = $1', [SUSPENDED])
  await owner.end()
  await app.$client.end()
})

test('create and list: every field comes back, sorted by name, only in its own business', async () => {
  const corte = await create(A)
  assert.deepEqual(corte, { id: corte.id, ...input, archivedAt: null })
  const barba = await create(A, { name: 'Barba', description: null, category: null, price: null, hidden: false })
  assert.deepEqual(await services.list(A, false), [barba, corte])
  assert.deepEqual(await services.list(B, true), [])
})

test('update: only the fields given; the price changes as a whole; another business reads as not found', async () => {
  const s = await create(A, { name: 'Tinte' })
  assert.deepEqual(await services.update(A, s.id, { durationMin: 45 }), { ...s, durationMin: 45 })
  assert.deepEqual(await services.update(A, s.id, { price: { kind: 'free', amountCents: null }, description: null }), { ...s, durationMin: 45, description: null, price: { kind: 'free', amountCents: null } })
  assert.equal(await services.update(B, s.id, { name: 'Robado' }), 'not_found')
  assert.equal(await services.update(A, randomUUID(), { hidden: false }), 'not_found')
  assert.equal((await services.list(A, false)).find((x) => x.id === s.id)?.name, 'Tinte')
})

test('archive and restore: listed only when asked, and archiving twice keeps the first date', async () => {
  const s = await create(A, { name: 'Viejo' })
  const archived = (await services.update(A, s.id, { archived: true })) as ServiceRow
  assert.ok(archived.archivedAt instanceof Date)
  assert.deepEqual(await services.update(A, s.id, { archived: true }), archived)
  assert.equal((await services.list(A, false)).some((x) => x.id === s.id), false)
  assert.deepEqual((await services.list(A, true)).find((x) => x.id === s.id), archived)
  assert.deepEqual(await services.update(A, s.id, { archived: false }), s)
  assert.ok((await services.list(A, false)).some((x) => x.id === s.id))
})

test('a suspended business writes nothing', async () => {
  const s = await create(SUSPENDED)
  await owner.query('UPDATE tenant_account SET suspended_at = now() WHERE organization_id = $1', [SUSPENDED])
  assert.equal(await services.create(SUSPENDED, input), 'suspended')
  assert.equal(await services.update(SUSPENDED, s.id, { name: 'Otro' }), 'suspended')
  assert.deepEqual(await services.list(SUSPENDED, true), [s])
})

test('Postgres refuses what core would, on any write path', async () => {
  const insert = (over: Partial<typeof schema.service.$inferInsert>) => withTenant(app, A, (tx) => tx.insert(schema.service).values({ tenantId: A, name: 'X', durationMin: 30, ...over }))
  for (const bad of [
    { name: ' ' }, { name: 'x'.repeat(101) }, { description: 'x'.repeat(1001) }, { category: 'x'.repeat(51) }, { durationMin: 4 }, { durationMin: 1441 }, { bufferBeforeMin: -1 }, { bufferAfterMin: 241 },
    { priceKind: 'fixed' }, { priceKind: 'from', priceCents: -1 }, { priceKind: 'free', priceCents: 0 }, { priceCents: 500 }, { priceKind: 'hourly' as 'fixed', priceCents: 1 },
  ] as const) {
    await assert.rejects(insert(bad), (e) => (e as { cause?: { code?: string } }).cause?.code === '23514', JSON.stringify(bad).slice(0, 60))
  }
})
