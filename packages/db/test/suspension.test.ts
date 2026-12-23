// Integration test (SA-03): a suspended tenant is read-only in Postgres, its data is kept, every change is audited.
// Needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db
// db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { count, eq, sql } from 'drizzle-orm'
import pg from 'pg'
import { createDb, makeBookingRepository, makeTenantAdmin, schema, withTenant } from '../src/index.ts'
import { cleanupTenants, seedAgenda } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const admin = makeTenantAdmin(app)
const orgs: string[] = []

/** Business tables that stay writable while suspended: messages already queued keep their delivery state. */
const WRITABLE_WHILE_SUSPENDED = new Set(['notification', 'notification_delivery'])

async function tenant() {
  const id = `org-${randomUUID()}`
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $2, $3, now())', [id, 'Test', id])
  orgs.push(id)
  return id
}

// Drizzle wraps the Postgres error; the SQLSTATE and constraint are on `cause`.
const suspended = (err: unknown) => {
  const cause = (err as { cause?: { code?: string; constraint?: string } }).cause
  return cause?.code === '23514' && cause?.constraint === 'tenant_suspended'
}

before(async () => {
  await owner.connect()
})

after(async () => {
  await cleanupTenants(owner, orgs)
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM tenant_status_event WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM tenant_account WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [orgs])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('every business table but the notification ones refuses writes of a suspended tenant', async () => {
  const { rows } = await owner.query(`
    select c.relname as name,
           exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                   where t.tgrelid = c.oid and p.proname = 'tenant_writable_check' and not t.tgisinternal) as guarded
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = c.relname and column_name = 'tenant_id')`)
  const missing = rows.filter((r) => !r.guarded && !WRITABLE_WHILE_SUSPENDED.has(r.name) && r.name !== 'rls_probe').map((r) => r.name)
  assert.deepEqual(missing, [], `business tables without tenant_writable_check: ${missing.join(', ')}`)
})

test('suspended: reads work, writes fail, nothing is deleted; reactivated: writes work again; both audited', async () => {
  const t = await tenant()
  const agenda = await seedAgenda(app, t)
  const at = new Date(Date.UTC(2027, 0, 4, 15))
  const row = { tenantId: t, ...agenda, startsAt: at, endsAt: new Date(at.getTime() + 1_800_000), occupiedFrom: at, occupiedTo: new Date(at.getTime() + 1_800_000), createdBy: 'test', now: new Date() }
  const bookings = makeBookingRepository(app)
  assert.equal(typeof (await bookings.insert(row)), 'object')

  assert.equal(await admin.suspend(t, { actorId: 'staff-1', reason: 'unpaid' }), 'ok')
  // Read-only: the data is all there and readable.
  const counts = () =>
    withTenant(app, t, async (tx) => ({
      appointments: (await tx.select({ n: count() }).from(schema.appointment))[0]!.n,
      professionals: (await tx.select({ n: count() }).from(schema.professional))[0]!.n,
    }))
  assert.deepEqual(await counts(), { appointments: 1, professionals: 1 })
  // Every kind of write fails, through any path.
  assert.equal(await bookings.insert({ ...row, startsAt: new Date(at.getTime() + 3_600_000), endsAt: new Date(at.getTime() + 5_400_000), occupiedFrom: new Date(at.getTime() + 3_600_000), occupiedTo: new Date(at.getTime() + 5_400_000) }), 'suspended')
  await assert.rejects(withTenant(app, t, (tx) => tx.insert(schema.location).values({ tenantId: t, name: 'More' })), suspended)
  await assert.rejects(withTenant(app, t, (tx) => tx.update(schema.professional).set({ name: 'Renamed' }).where(eq(schema.professional.id, agenda.professionalId))), suspended)
  await assert.rejects(withTenant(app, t, (tx) => tx.delete(schema.service).where(eq(schema.service.id, agenda.serviceId))), suspended)
  assert.deepEqual(await counts(), { appointments: 1, professionals: 1 })
  assert.equal(await admin.suspend(t, { actorId: 'staff-1', reason: 'again' }), 'already_suspended')

  assert.equal(await admin.reactivate(t, { actorId: 'staff-2', reason: 'paid' }), 'ok')
  await withTenant(app, t, (tx) => tx.insert(schema.location).values({ tenantId: t, name: 'More' }))
  assert.equal(await admin.reactivate(t, { actorId: 'staff-2', reason: 'again' }), 'not_suspended')

  const { rows } = await owner.query('SELECT kind, actor_id, reason FROM tenant_status_event WHERE organization_id = $1 ORDER BY at, id', [t])
  assert.deepEqual(rows, [
    { kind: 'suspended', actor_id: 'staff-1', reason: 'unpaid' },
    { kind: 'reactivated', actor_id: 'staff-2', reason: 'paid' },
  ])
  const detail = await admin.detail(t)
  if (detail === 'not_found') throw new Error('expected the tenant')
  assert.deepEqual(
    detail.statusHistory.map((h) => [h.kind, h.actor, h.reason]),
    [
      ['reactivated', 'staff-2', 'paid'],
      ['suspended', 'staff-1', 'unpaid'],
    ],
  )
  assert.equal(detail.status, 'active')
})

test('the audit is append-only', async () => {
  const t = await tenant()
  await admin.suspend(t, { actorId: 's', reason: 'abuse' })
  await assert.rejects(app.update(schema.tenantStatusEvent).set({ reason: 'edited' }).where(eq(schema.tenantStatusEvent.organizationId, t)))
  await assert.rejects(app.delete(schema.tenantStatusEvent).where(eq(schema.tenantStatusEvent.organizationId, t)))
})

test('a write in flight finishes before the suspension; no write slips in after it', async () => {
  const t = await tenant()
  const writer = new pg.Client({ connectionString: APP_URL })
  await writer.connect()
  try {
    await writer.query('BEGIN')
    await writer.query("SELECT set_config('app.tenant_id', $1, true)", [t])
    await writer.query('INSERT INTO location (tenant_id, name) VALUES ($1, $2)', [t, 'In flight'])
    let done = false
    const suspending = admin.suspend(t, { actorId: 's', reason: 'abuse' }).finally(() => {
      done = true
    })
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(done, false, 'the suspension waits for the write in flight')
    await writer.query('COMMIT')
    assert.equal(await suspending, 'ok')
  } finally {
    await writer.end()
  }
  const kept = await withTenant(app, t, (tx) => tx.select({ n: count() }).from(schema.location))
  assert.equal(kept[0]!.n, 1)
  await assert.rejects(withTenant(app, t, (tx) => tx.insert(schema.location).values({ tenantId: t, name: 'Late' })), suspended)
})

test('unknown tenants are reported', async () => {
  assert.equal(await admin.suspend(`org-${randomUUID()}`, { actorId: 's', reason: 'r' }), 'not_found')
  assert.equal(await admin.reactivate(`org-${randomUUID()}`, { actorId: 's', reason: 'r' }), 'not_found')
})

test('a tenant id without an organization (tests, seeds) stays writable', async () => {
  const t = `tenant-${randomUUID()}`
  orgs.push(t)
  await withTenant(app, t, (tx) => tx.execute(sql`insert into location (tenant_id, name) values (${t}, 'x')`))
})
