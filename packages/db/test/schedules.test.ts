// Integration test (NA-14): weekly hours of a business and its professionals. Needs the local Postgres
// (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeBookingRepository, makePlanCatalog, makeScheduleRepository, type ScheduleBlockRow } from '../src/index.ts'
import { cleanupTenants, seedAgenda } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

// Core's `weekdaysOutside`, repeated for normalized weeks: db does not import core.
const weekdaysOutside = (hours: readonly ScheduleBlockRow[], opening: readonly ScheduleBlockRow[]) => [
  ...new Set(hours.filter((h) => !opening.some((o) => o.weekday === h.weekday && o.start <= h.start && h.end <= o.end)).map((h) => h.weekday)),
]
const owner = new pg.Client({ connectionString: OWNER_URL })
const [app, app2] = [createDb(APP_URL), createDb(APP_URL)]
const [schedules, schedules2] = [makeScheduleRepository(app, { weekdaysOutside }), makeScheduleRepository(app2, { weekdaysOutside })]
const run = randomUUID().slice(0, 8)
const tenants: string[] = []
const plans: string[] = []
const b = (weekday: number, start: string, end: string): ScheduleBlockRow => ({ weekday, start, end })
const SPLIT = [b(1, '09:00', '13:00'), b(1, '15:00', '19:00')]

const business = async () => {
  const id = `sch-${run}-${tenants.length}`
  tenants.push(id)
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())', [id])
  await owner.query('INSERT INTO tenant_account (organization_id) VALUES ($1)', [id])
  return id
}
const hoursOf = async (professionalId: string) => (await owner.query('SELECT count(*)::int AS n FROM professional_hours WHERE professional_id = $1', [professionalId])).rows[0].n as number

before(() => owner.connect())
after(async () => {
  await cleanupTenants(owner, tenants)
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  for (const table of ['subscription_event', 'tenant_subscription', 'tenant_account']) await owner.query(`DELETE FROM ${table} WHERE organization_id = ANY($1)`, [tenants])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [tenants])
  await owner.query('DELETE FROM plan_version WHERE plan_id = ANY($1)', [plans])
  await owner.query('DELETE FROM plan WHERE id = ANY($1)', [plans])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
  await app2.$client.end()
})

test('opening hours: a business without a location gets its first one; the week is replaced whole', async () => {
  const t = await business()
  assert.deepEqual(await schedules.get(t), { timeZone: null, blocks: [], professionals: [] })
  assert.deepEqual(await schedules.setOpening(t, SPLIT), { timeZone: 'America/Guayaquil', blocks: SPLIT, professionals: [] })
  const next = [b(0, '00:00', '24:00'), b(2, '10:00', '12:00')]
  await schedules.setOpening(t, next)
  assert.deepEqual(await schedules.get(t), { timeZone: 'America/Guayaquil', blocks: next, professionals: [] })
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM location WHERE tenant_id = $1', [t])).rows[0].n, 1)
})

test("a professional's split shift is stored, read by the booking engine, and refused outside the opening hours", async () => {
  const t = await business()
  const { professionalId, serviceId } = await seedAgenda(app, t)
  assert.deepEqual(await schedules.setProfessional(t, professionalId, SPLIT), { outsideWeekdays: [1] })
  await schedules.setOpening(t, [b(1, '08:00', '20:00')])
  assert.deepEqual(await schedules.setProfessional(t, professionalId, SPLIT), { timeZone: 'America/Guayaquil', blocks: [b(1, '08:00', '20:00')], professionals: [{ id: professionalId, name: 'Ana', userId: null, blocks: SPLIT }] })
  assert.deepEqual(await schedules.setProfessional(t, professionalId, [...SPLIT, b(2, '09:00', '10:00')]), { outsideWeekdays: [2] })
  const context = await makeBookingRepository(app).loadContext(t, professionalId, serviceId, { from: new Date(), to: new Date() })
  assert.ok(context.found)
  assert.deepEqual(context.professional.hours[1], [{ start: '09:00:00', end: '13:00:00' }, { start: '15:00:00', end: '19:00:00' }])
})

test('opening hours that leave professionals outside are refused whole, naming them', async () => {
  const t = await business()
  const { professionalId } = await seedAgenda(app, t, { hours: [{ start: '09:00', end: '18:00' }] })
  const before = await schedules.get(t)
  const weekdays = Array.from({ length: 7 }, (_, d) => b(d, '09:00', '18:00'))
  assert.deepEqual(await schedules.setOpening(t, weekdays.map((x) => (x.weekday === 6 ? b(6, '09:00', '13:00') : x)).filter((x) => x.weekday !== 0)), { outside: [{ id: professionalId, name: 'Ana', weekdays: [0, 6] }] })
  assert.deepEqual(await schedules.get(t), before)
  await schedules.setProfessional(t, professionalId, [])
  assert.deepEqual(await schedules.setOpening(t, []), { ...before, blocks: [], professionals: [{ ...before.professionals[0], blocks: [] }] })
})

test('an archived professional is not listed, edited or in the way; hours that no longer fit are dropped', async () => {
  const t = await business()
  const { professionalId } = await seedAgenda(app, t, { hours: [{ start: '09:00', end: '18:00' }] })
  await owner.query('UPDATE professional SET archived_at = now() WHERE id = $1', [professionalId])
  assert.deepEqual((await schedules.get(t)).professionals, [])
  assert.equal(await schedules.setProfessional(t, professionalId, []), 'not_found')
  await schedules.setOpening(t, Array.from({ length: 7 }, (_, d) => b(d, '08:00', '18:00')))
  assert.equal(await hoursOf(professionalId), 7)
  await schedules.setOpening(t, [b(1, '09:00', '18:00')])
  assert.equal(await hoursOf(professionalId), 0)
})

test('another business: nothing read, and its professional is not found', async () => {
  const [t, other] = [await business(), await business()]
  const { professionalId } = await seedAgenda(app, t, { hours: [{ start: '09:00', end: '18:00' }] })
  assert.deepEqual((await schedules.get(other)).professionals, [])
  assert.equal(await schedules.setProfessional(other, professionalId, []), 'not_found')
  await schedules.setOpening(other, [])
  assert.equal(await hoursOf(professionalId), 7)
})

test('a suspended business changes nothing, not even an empty week; a plan without locations is named', async () => {
  const t = await business()
  const { professionalId } = await seedAgenda(app, t)
  await owner.query('UPDATE tenant_account SET suspended_at = now() WHERE organization_id = $1', [t])
  assert.equal(await schedules.setOpening(t, []), 'suspended')
  assert.equal(await schedules.setProfessional(t, professionalId, []), 'suspended')

  const limited = await business()
  const catalog = makePlanCatalog(app)
  const plan = await catalog.create({ code: `sch-${run}`, name: 'Plan', terms: { priceCents: 0, currency: 'USD', maxProfessionals: null, maxLocations: 0, maxBookingsPerMonth: null, whatsappCredits: 0, smsCredits: 0, modules: [] }, actorId: 's' })
  if (plan === 'code_taken') throw new Error(plan)
  plans.push(plan.id)
  await catalog.assignPlan(limited, plan.id, { actorId: 's', reason: 'r' })
  assert.deepEqual(await schedules.setOpening(limited, SPLIT), { planLimit: 'maxLocations' })
})

test('closing a day while a professional takes it: one of the two is refused, never both applied', async () => {
  for (let i = 0; i < 10; i++) {
    const t = await business()
    const { professionalId } = await seedAgenda(app, t)
    await schedules.setOpening(t, [b(1, '09:00', '19:00')])
    const [closed, taken] = await Promise.all([schedules.setOpening(t, []), schedules2.setProfessional(t, professionalId, SPLIT)])
    const { blocks, professionals } = await schedules.get(t)
    assert.deepEqual(weekdaysOutside(professionals[0]!.blocks, blocks), [])
    assert.equal(Number('outside' in (closed as object)) + Number('outsideWeekdays' in (taken as object)), 1)
  }
})
