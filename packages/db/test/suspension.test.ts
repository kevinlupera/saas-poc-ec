// Integration test (SA-03): a suspended tenant is read-only in Postgres, its data is kept, every change is audited.
// Needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db
// db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { count, eq, sql } from 'drizzle-orm'
import pg from 'pg'
import { createDb, isTenantSuspendedError, makeBookingRepository, makeTenantAdmin, schema, withTenant } from '../src/index.ts'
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
  const window = { from: at, to: new Date(at.getTime() + 86_400_000) }
  const suspendedFlag = async () => {
    const ctx = await bookings.loadContext(t, agenda.professionalId, agenda.serviceId, window)
    return ctx.found ? ctx.suspended : undefined
  }
  assert.equal(await suspendedFlag(), false)

  assert.equal(await admin.suspend(t, { actorId: 'staff-1', reason: 'unpaid' }), 'ok')
  assert.equal(await suspendedFlag(), true)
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

test('a suspended tenant at its plan limit reads as suspended, not over the limit', async () => {
  const t = await tenant()
  const agenda = await seedAgenda(app, t)
  const planId = (await owner.query("INSERT INTO plan (code, name) VALUES ($1, 'Tiny') RETURNING id", [`tiny-${randomUUID().slice(0, 8)}`])).rows[0].id
  const version = (await owner.query("INSERT INTO plan_version (plan_id, version, price_cents, currency, max_locations, whatsapp_credits, sms_credits, modules, created_by) VALUES ($1, 1, 0, 'USD', 1, 0, 0, '{}', 'test') RETURNING id", [planId])).rows[0].id
  await owner.query('UPDATE plan SET current_version_id = $1 WHERE id = $2', [version, planId])
  await owner.query('INSERT INTO tenant_subscription (organization_id, plan_version_id) VALUES ($1, $2)', [t, version])
  await admin.suspend(t, { actorId: 's', reason: 'abuse' })
  await assert.rejects(withTenant(app, t, (tx) => tx.insert(schema.location).values({ tenantId: t, name: 'Over' })), suspended)
  assert.ok(agenda.locationId)
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM tenant_subscription WHERE organization_id = $1', [t])
  await owner.query('DELETE FROM plan_version WHERE plan_id = $1', [planId])
  await owner.query('DELETE FROM plan WHERE id = $1', [planId])
  await owner.query('COMMIT')
})

test('removing a user linked to a professional of a suspended tenant still works; nothing else changes', async () => {
  const t = await tenant()
  const userId = `u-${randomUUID()}`
  await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, true, now(), now())', [userId, 'P', `${userId}@example.test`])
  const agenda = await seedAgenda(app, t, { userId })
  await admin.suspend(t, { actorId: 's', reason: 'abuse' })
  // Only the foreign key's cascade gets through: the same change sent directly is refused.
  await assert.rejects(withTenant(app, t, (tx) => tx.update(schema.professional).set({ userId: null }).where(eq(schema.professional.id, agenda.professionalId))), suspended)
  await owner.query('DELETE FROM "user" WHERE id = $1', [userId])
  const pro = await withTenant(app, t, (tx) => tx.select({ userId: schema.professional.userId, name: schema.professional.name }).from(schema.professional).where(eq(schema.professional.id, agenda.professionalId)))
  assert.deepEqual(pro, [{ userId: null, name: 'Ana' }])
  // Any other change to the professional is still refused.
  await assert.rejects(withTenant(app, t, (tx) => tx.update(schema.professional).set({ name: 'Other', userId: null }).where(eq(schema.professional.id, agenda.professionalId))), suspended)
})

test('a suspended tenant gets no new API key, by any endpoint', async () => {
  const t = await tenant()
  await admin.suspend(t, { actorId: 's', reason: 'abuse' })
  await assert.rejects(
    owner.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'default', $2, $3, now(), now())", [randomUUID(), randomUUID(), t]),
    // Better Auth wraps the pg error; the API maps it to 423 through `isTenantSuspendedError`.
    (e: unknown) => isTenantSuspendedError(e) && isTenantSuspendedError(new Error('wrapped', { cause: e })),
  )
  assert.equal(isTenantSuspendedError(new Error('other')), false)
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
