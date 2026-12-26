// Integration test (SA-07): plans, versions, subscriptions and the Postgres plan limits. Needs the local Postgres
// (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import pg from 'pg'
import { createDb, makeBookingRepository, makePlanCatalog, schema, withTenant, type PlanTermsRow } from '../src/index.ts'
import { cleanupTenants, seedAgenda } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const catalog = makePlanCatalog(app)
const run = randomUUID().slice(0, 8)
const tenants: string[] = []
const planIds: string[] = []

const terms = (over: Partial<PlanTermsRow> = {}): PlanTermsRow => ({
  priceCents: 1900,
  currency: 'USD',
  maxProfessionals: null,
  maxLocations: null,
  maxBookingsPerMonth: null,
  whatsappCredits: 0,
  smsCredits: 0,
  modules: [],
  ...over,
})

/** A tenant is a Better Auth organization (created by the owner role, as Better Auth would). */
async function tenant() {
  const id = `org-${randomUUID()}`
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $2, $3, now())', [id, 'Test', id])
  tenants.push(id)
  return id
}

async function newPlan(code: string, t: PlanTermsRow = terms()) {
  const created = await catalog.create({ code: `${code}-${run}`, name: code, terms: t, actorId: 'staff-1' })
  assert.notEqual(created, 'code_taken')
  if (created === 'code_taken') throw new Error('unreachable')
  planIds.push(created.id)
  return created
}

const events = async (tenantId: string) =>
  (await owner.query('SELECT kind, from_plan_version_id, to_plan_version_id, actor_id, reason FROM subscription_event WHERE organization_id = $1 ORDER BY at, id', [tenantId])).rows
const planOf = async (tenantId: string) =>
  (await owner.query('SELECT plan_version_id FROM tenant_subscription WHERE organization_id = $1', [tenantId])).rows[0]?.plan_version_id

before(async () => {
  await owner.connect()
})

after(async () => {
  await cleanupTenants(owner, tenants)
  // Test cleanup only: replica mode skips the append-only triggers (superuser maintenance path).
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM subscription_event WHERE organization_id = ANY($1)', [tenants])
  // Replica mode also skips the cascade from organization, so subscriptions go first, by hand.
  await owner.query('DELETE FROM tenant_subscription WHERE organization_id = ANY($1)', [tenants])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [tenants])
  await owner.query('DELETE FROM plan_version WHERE plan_id = ANY($1)', [planIds])
  await owner.query('DELETE FROM plan WHERE id = ANY($1)', [planIds])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

// Drizzle wraps the Postgres error; the SQLSTATE and constraint are on `cause`.
const pgError = (code: string, constraint?: string) => (err: unknown) => {
  const cause = (err as { cause?: { code?: string; constraint?: string } }).cause
  return cause?.code === code && (constraint === undefined || cause?.constraint === constraint)
}

test('a new plan starts at version 1 with its terms; a taken code is reported', async () => {
  const p = await newPlan('basic', terms({ maxProfessionals: 2, modules: ['agenda'] }))
  assert.equal(p.current.version, 1)
  assert.equal(p.current.maxProfessionals, 2)
  assert.deepEqual(p.current.modules, ['agenda'])
  assert.deepEqual(p.subscribers, { current: 0, outdated: 0 })
  assert.equal(await catalog.create({ code: `basic-${run}`, name: 'Again', terms: terms(), actorId: 'staff-1' }), 'code_taken')
  assert.ok((await catalog.list()).some((x) => x.id === p.id))
})

test('a published version is immutable, and history is append-only', async () => {
  const p = await newPlan('frozen')
  await assert.rejects(app.update(schema.planVersion).set({ priceCents: 1 }).where(eq(schema.planVersion.id, p.current.id)), pgError('42501'))
  await assert.rejects(app.delete(schema.planVersion).where(eq(schema.planVersion.id, p.current.id)), pgError('42501'))
  const t = await tenant()
  assert.equal(await catalog.assignPlan(t, p.id, { actorId: 'staff-1', reason: 'sold' }), 'ok')
  await assert.rejects(app.update(schema.subscriptionEvent).set({ reason: 'edited' }).where(eq(schema.subscriptionEvent.organizationId, t)), pgError('42501'))
  await assert.rejects(app.delete(schema.subscriptionEvent).where(eq(schema.subscriptionEvent.organizationId, t)), pgError('42501'))
})

test('the current version must belong to its plan', async () => {
  const a = await newPlan('own-a')
  const b = await newPlan('own-b')
  await assert.rejects(app.update(schema.plan).set({ currentVersionId: b.current.id }).where(eq(schema.plan.id, a.id)), pgError('23503'))
})

test('a new version does not change subscribers until they are migrated explicitly', async () => {
  const p = await newPlan('pro', terms({ maxProfessionals: 1 }))
  const t1 = await tenant()
  const t2 = await tenant()
  assert.equal(await catalog.assignPlan(t1, p.id, { actorId: 'staff-1', reason: 'sold' }), 'ok')
  assert.equal(await catalog.assignPlan(t2, p.id, { actorId: 'staff-1', reason: 'sold' }), 'ok')

  const v2 = await catalog.publishVersion(p.id, { name: 'Pro 2027', terms: terms({ priceCents: 2900, maxProfessionals: 5 }), actorId: 'staff-2' })
  assert.notEqual(v2, 'not_found')
  if (v2 === 'not_found') return
  assert.equal(v2.name, 'Pro 2027')
  assert.equal(v2.current.version, 2)
  assert.deepEqual(v2.subscribers, { current: 0, outdated: 2 })
  assert.equal(await planOf(t1), p.current.id)

  // A tenant assigned now gets the current version.
  const t3 = await tenant()
  await catalog.assignPlan(t3, p.id, { actorId: 'staff-1', reason: 'sold' })
  assert.equal(await planOf(t3), v2.current.id)

  assert.deepEqual(await catalog.migrateSubscribers(p.id, { actorId: 'staff-2', reason: 'price change' }), { migrated: 2, version: 2 })
  assert.equal(await planOf(t1), v2.current.id)
  assert.deepEqual(await events(t1), [
    { kind: 'assigned', from_plan_version_id: null, to_plan_version_id: p.current.id, actor_id: 'staff-1', reason: 'sold' },
    { kind: 'migrated', from_plan_version_id: p.current.id, to_plan_version_id: v2.current.id, actor_id: 'staff-2', reason: 'price change' },
  ])
  // Nothing left to migrate.
  assert.deepEqual(await catalog.migrateSubscribers(p.id, { actorId: 'staff-2', reason: 'again' }), { migrated: 0, version: 2 })
  assert.deepEqual((await catalog.list()).find((x) => x.id === p.id)?.subscribers, { current: 3, outdated: 0 })
})

test('assigning the plan a tenant already has records nothing; a move records where it came from', async () => {
  const a = await newPlan('move-a')
  const b = await newPlan('move-b')
  const t = await tenant()
  await catalog.assignPlan(t, a.id, { actorId: 'staff-1', reason: 'first' })
  await catalog.assignPlan(t, a.id, { actorId: 'staff-1', reason: 'same again' })
  await catalog.assignPlan(t, b.id, { actorId: 'staff-1', reason: 'upgrade' })
  assert.deepEqual(
    (await events(t)).map((e) => [e.kind, e.from_plan_version_id, e.to_plan_version_id, e.reason]),
    [
      ['assigned', null, a.current.id, 'first'],
      ['assigned', a.current.id, b.current.id, 'upgrade'],
    ],
  )
})

test('two first assignments at once: one history row each, the second records where it came from', async () => {
  const x = await newPlan('race-x')
  const y = await newPlan('race-y')
  const t = await tenant()
  const pools = [createDb(APP_URL), createDb(APP_URL)]
  await Promise.all([
    makePlanCatalog(pools[0]!).assignPlan(t, x.id, { actorId: 'a', reason: 'x' }),
    makePlanCatalog(pools[1]!).assignPlan(t, y.id, { actorId: 'b', reason: 'y' }),
  ]).finally(() => Promise.all(pools.map((db) => db.$client.end())))
  // Checked by content: either assignment may take the tenant lock first.
  const rows = await events(t)
  assert.equal(rows.length, 2)
  const first = rows.find((r) => r.from_plan_version_id === null)
  const second = rows.find((r) => r.from_plan_version_id !== null)
  assert.ok(first && second)
  assert.equal(second.from_plan_version_id, first.to_plan_version_id)
  assert.equal(await planOf(t), second.to_plan_version_id)
  // `at` is when each change happened, so history sorts in the order the changes took effect.
  assert.equal(rows[0], first)
})

test('an assignment that waits for a publish in flight gets the version published', async () => {
  const p = await newPlan('inflight')
  const t = await tenant()
  const publisher = new pg.Client({ connectionString: OWNER_URL })
  await publisher.connect()
  try {
    await publisher.query('BEGIN')
    await publisher.query('SELECT id FROM plan WHERE id = $1 FOR UPDATE', [p.id])
    const { rows } = await publisher.query(
      "INSERT INTO plan_version (plan_id, version, price_cents, currency, whatsapp_credits, sms_credits, modules, created_by) VALUES ($1, 2, 0, 'USD', 0, 0, '{}', 'test') RETURNING id",
      [p.id],
    )
    await publisher.query('UPDATE plan SET current_version_id = $1 WHERE id = $2', [rows[0].id, p.id])
    const assigning = catalog.assignPlan(t, p.id, { actorId: 's', reason: 'r' })
    await new Promise((r) => setTimeout(r, 200))
    await publisher.query('COMMIT')
    assert.equal(await assigning, 'ok')
    assert.equal(await planOf(t), rows[0].id)
  } finally {
    await publisher.end()
  }
})

test('unknown plans and tenants are reported, malformed ids included', async () => {
  const p = await newPlan('lookup')
  const t = await tenant()
  assert.equal(await catalog.assignPlan(t, randomUUID(), { actorId: 's', reason: 'r' }), 'plan_not_found')
  assert.equal(await catalog.assignPlan(t, 'not-a-uuid', { actorId: 's', reason: 'r' }), 'plan_not_found')
  assert.equal(await catalog.assignPlan(`org-${randomUUID()}`, p.id, { actorId: 's', reason: 'r' }), 'tenant_not_found')
  assert.equal(await catalog.publishVersion('not-a-uuid', { name: 'x', terms: terms(), actorId: 's' }), 'not_found')
  assert.equal(await catalog.migrateSubscribers(randomUUID(), { actorId: 's', reason: 'r' }), 'not_found')
})

test('professional and location limits are enforced by Postgres, per tenant', async () => {
  const p = await newPlan('small', terms({ maxProfessionals: 1, maxLocations: 1 }))
  const t = await tenant()
  const other = await tenant()
  await catalog.assignPlan(t, p.id, { actorId: 's', reason: 'r' })
  await catalog.assignPlan(other, p.id, { actorId: 's', reason: 'r' })
  const agenda = await seedAgenda(app, t)
  await seedAgenda(app, other) // another tenant's rows never count against this one
  await assert.rejects(
    withTenant(app, t, (tx) => tx.insert(schema.professional).values({ tenantId: t, locationId: agenda.locationId, name: 'Two' })),
    pgError('23514', 'plan_limit_professionals'),
  )
  await assert.rejects(withTenant(app, t, (tx) => tx.insert(schema.location).values({ tenantId: t, name: 'Second' })), pgError('23514', 'plan_limit_locations'))
  // A plan with room again: the same writes pass.
  const big = await newPlan('big', terms({ maxProfessionals: 2, maxLocations: null }))
  await catalog.assignPlan(t, big.id, { actorId: 's', reason: 'upgrade' })
  await withTenant(app, t, (tx) => tx.insert(schema.professional).values({ tenantId: t, locationId: agenda.locationId, name: 'Two' }))
  await withTenant(app, t, (tx) => tx.insert(schema.location).values({ tenantId: t, name: 'Second' }))
})

test('an archived professional frees their place, and coming back needs one (NA-13)', async () => {
  const p = await newPlan('leave', terms({ maxProfessionals: 1 }))
  const t = await tenant()
  await catalog.assignPlan(t, p.id, { actorId: 's', reason: 'r' })
  const agenda = await seedAgenda(app, t)
  const archive = (id: string, archivedAt: Date | null) => withTenant(app, t, (tx) => tx.update(schema.professional).set({ archivedAt }).where(eq(schema.professional.id, id)))
  await archive(agenda.professionalId, new Date())
  await archive(agenda.professionalId, null)
  await archive(agenda.professionalId, new Date())
  const [two] = await withTenant(app, t, (tx) => tx.insert(schema.professional).values({ tenantId: t, locationId: agenda.locationId, name: 'Two' }).returning())
  await assert.rejects(archive(agenda.professionalId, null), pgError('23514', 'plan_limit_professionals'))
  await archive(two!.id, new Date())
  await archive(agenda.professionalId, null)
})

test('a tenant without a plan has no limits', async () => {
  const t = await tenant()
  const agenda = await seedAgenda(app, t)
  await withTenant(app, t, (tx) => tx.insert(schema.professional).values({ tenantId: t, locationId: agenda.locationId, name: 'More' }))
})

test('a booking takes the plan-limit lock even without a limit, so a limit given meanwhile cannot deadlock it', async () => {
  const t = await tenant()
  const agenda = await seedAgenda(app, t)
  const holder = new pg.Client({ connectionString: OWNER_URL })
  await holder.connect()
  try {
    await holder.query('BEGIN')
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('plan_limit:bookings:' || $1, 0))", [t])
    const at = new Date(Date.UTC(2027, 0, 5, 15))
    let done = false
    const booking = makeBookingRepository(app)
      .insert({ tenantId: t, ...agenda, startsAt: at, endsAt: new Date(at.getTime() + 1_800_000), occupiedFrom: at, occupiedTo: new Date(at.getTime() + 1_800_000), createdBy: 'test', now: new Date() })
      .finally(() => (done = true))
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(done, false, 'the booking must wait for the lock, as it does with a limit')
    await holder.query('COMMIT')
    assert.ok(typeof (await booking) === 'object')
  } finally {
    await holder.end()
  }
})

test('the monthly window is the same for every location: the month of the tenant\'s first location', async () => {
  const p = await newPlan('zones', terms({ maxBookingsPerMonth: 1 }))
  const t = await tenant()
  await catalog.assignPlan(t, p.id, { actorId: 's', reason: 'r' })
  // First location 14 h ahead of UTC, the booked one 11 h behind: their months start 25 h apart.
  const first = await seedAgenda(app, t, { timeZone: 'Pacific/Kiritimati' })
  const booked = await seedAgenda(app, t, { timeZone: 'Pacific/Pago_Pago' })
  const { rows } = await owner.query("SELECT date_trunc('month', now() AT TIME ZONE 'Pacific/Kiritimati') AT TIME ZONE 'Pacific/Kiritimati' AS start")
  // Created just after the first location's month began (before the booked location's month began, most of the month).
  const createdAt = new Date((rows[0].start as Date).getTime() + 60_000)
  const at = new Date(Date.UTC(2027, 0, 4, 15))
  await withTenant(app, t, (tx) =>
    tx.insert(schema.appointment).values({ tenantId: t, ...first, status: 'confirmed', startsAt: at, endsAt: new Date(at.getTime() + 1_800_000), occupiedFrom: at, occupiedTo: new Date(at.getTime() + 1_800_000), createdBy: 'test', createdAt }),
  )
  const result = await makeBookingRepository(app).insert({
    tenantId: t,
    ...booked,
    startsAt: at,
    endsAt: new Date(at.getTime() + 1_800_000),
    occupiedFrom: at,
    occupiedTo: new Date(at.getTime() + 1_800_000),
    createdBy: 'test',
    now: new Date(),
  })
  assert.equal(result, 'plan_limit')
})

test('monthly bookings: the booking repository answers plan_limit, cancelled ones still count, races take at most the limit', async () => {
  const p = await newPlan('monthly', terms({ maxBookingsPerMonth: 3 }))
  const t = await tenant()
  await catalog.assignPlan(t, p.id, { actorId: 's', reason: 'r' })
  const agenda = await seedAgenda(app, t)
  const bookings = makeBookingRepository(app)
  const base = Date.UTC(2027, 0, 4, 15)
  const row = (i: number) => ({
    tenantId: t,
    ...agenda,
    startsAt: new Date(base + i * 3_600_000),
    endsAt: new Date(base + i * 3_600_000 + 1_800_000),
    occupiedFrom: new Date(base + i * 3_600_000),
    occupiedTo: new Date(base + i * 3_600_000 + 1_800_000),
    createdBy: 'test',
    now: new Date(),
  })
  const first = await bookings.insert(row(0))
  assert.ok(typeof first === 'object')
  // Cancelling must not free quota.
  await withTenant(app, t, (tx) => tx.update(schema.appointment).set({ status: 'cancelled' }).where(eq(schema.appointment.id, first.id)))
  // Two left, ten racing: exactly two win.
  const pools = Array.from({ length: 10 }, () => createDb(APP_URL))
  const results = await Promise.all(pools.map((db, i) => makeBookingRepository(db).insert(row(i + 1)))).finally(() => Promise.all(pools.map((db) => db.$client.end())))
  assert.equal(results.filter((r) => typeof r === 'object').length, 2)
  assert.equal(results.filter((r) => r === 'plan_limit').length, 8)
})
