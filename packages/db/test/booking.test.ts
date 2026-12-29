// Integration test (rule 2, T-03): needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`,
// `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import pg from 'pg'
import { createDb, HOLD_EXPIRY_ACTOR, HOLD_EXPIRY_REASON, makeBookingRepository, makeServiceRepository, schema, withTenant, type NewAppointmentRow } from '../src/index.ts'
import { cleanupTenants, seedAgenda, type Agenda } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const A = `tenant-a-${randomUUID()}`
const B = `tenant-b-${randomUUID()}`
const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)

before(async () => {
  await owner.connect()
})

after(async () => {
  await cleanupTenants(owner, [A, B])
  await owner.end()
  await app.$client.end()
})

const at = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00Z`)

/** Inserts an appointment directly (no booking logic), so only the database constraints decide. */
function insert(tenantId: string, agenda: Agenda, from: string, to: string, over: Partial<typeof schema.appointment.$inferInsert> = {}) {
  return withTenant(app, tenantId, (tx) =>
    tx
      .insert(schema.appointment)
      .values({ tenantId, ...agenda, status: 'confirmed', startsAt: at(from), endsAt: at(to), occupiedFrom: at(from), occupiedTo: at(to), createdBy: 'test', ...over })
      .returning({ id: schema.appointment.id }),
  )
}

// Drizzle wraps the Postgres error; the SQLSTATE is on `cause`.
const sqlState = (code: string) => (err: unknown) => (err as { cause?: { code?: string } }).cause?.code === code

test('two overlapping occupying appointments of one professional are rejected by the database (23P01)', async () => {
  const agenda = await seedAgenda(app, A)
  await insert(A, agenda, '10:00', '10:30')
  await assert.rejects(insert(A, agenda, '10:15', '10:45'), sqlState('23P01'))
  // Buffers count: an occupied interval that reaches into the first one also collides.
  await assert.rejects(insert(A, agenda, '10:30', '11:00', { occupiedFrom: at('10:20') }), sqlState('23P01'))
})

test('touching intervals, other professionals and other tenants do not collide', async () => {
  const agenda = await seedAgenda(app, A)
  const other = await seedAgenda(app, A)
  const foreign = await seedAgenda(app, B)
  await insert(A, agenda, '10:00', '10:30')
  await insert(A, agenda, '10:30', '11:00')
  await insert(A, other, '10:00', '10:30')
  await insert(B, foreign, '10:00', '10:30')
})

test('cancelled and no-show appointments do not block their time', async () => {
  const agenda = await seedAgenda(app, A)
  await insert(A, agenda, '10:00', '10:30', { status: 'cancelled' })
  await insert(A, agenda, '10:00', '10:30', { status: 'no_show' })
  await insert(A, agenda, '10:00', '10:30')
})

test('a hold must have an expiry, and an unexpired-looking hold still blocks until it is cancelled', async () => {
  const agenda = await seedAgenda(app, A)
  await assert.rejects(insert(A, agenda, '10:00', '10:30', { status: 'held' }), sqlState('23514'))
  await insert(A, agenda, '10:00', '10:30', { status: 'held', holdExpiresAt: at('09:00') })
  await assert.rejects(insert(A, agenda, '10:00', '10:30'), sqlState('23P01'))
})

test('the occupied interval must contain the appointment', async () => {
  const agenda = await seedAgenda(app, A)
  await assert.rejects(insert(A, agenda, '10:00', '10:30', { occupiedFrom: at('10:05') }), sqlState('23514'))
})

test('an appointment cannot point at another tenant professional', async () => {
  const foreign = await seedAgenda(app, B)
  const own = await seedAgenda(app, A)
  await assert.rejects(insert(A, { ...own, professionalId: foreign.professionalId }, '10:00', '10:30'), sqlState('23503'))
})

// --- Booking repository --------------------------------------------------------------------------------

const repo = makeBookingRepository(app)
const window = { from: at('00:00'), to: new Date('2026-12-15T00:00:00Z') }
const row = (tenantId: string, agenda: Agenda, from: string, to: string, over: Partial<NewAppointmentRow> = {}): NewAppointmentRow => ({
  tenantId,
  ...agenda,
  startsAt: at(from),
  endsAt: at(to),
  occupiedFrom: at(from),
  occupiedTo: at(to),
  createdBy: 'user-1',
  now: at('08:00'),
  ...over,
})

test('loadContext: weekly hours, buffers recovered from the occupied interval, cancelled left out', async () => {
  const agenda = await seedAgenda(app, A, { hours: [{ start: '09:00', end: '12:00' }], durationMin: 45, bufferAfterMin: 10 })
  await insert(A, agenda, '10:00', '10:30', { occupiedFrom: at('09:55'), occupiedTo: at('10:40') })
  await insert(A, agenda, '11:00', '11:30', { status: 'cancelled' })
  const ctx = await repo.loadContext(A, agenda.professionalId, agenda.serviceId, window)
  assert.equal(ctx.found, true)
  if (!ctx.found) return
  assert.equal(ctx.location.timeZone, 'America/Guayaquil')
  assert.deepEqual(ctx.location.hours[1], [{ start: '09:00:00', end: '12:00:00' }])
  assert.equal(ctx.professional.hours.length, 7)
  assert.deepEqual(ctx.service, { id: agenda.serviceId, durationMin: 45, bufferBeforeMin: 0, bufferAfterMin: 10 })
  assert.deepEqual(ctx.professional.appointments, [{ start: at('10:00'), end: at('10:30'), status: 'confirmed', bufferBeforeMin: 5, bufferAfterMin: 10 }])
})

test('loadContext: an unknown or foreign professional, or an unknown service, reads as missing', async () => {
  const own = await seedAgenda(app, A)
  const foreign = await seedAgenda(app, B)
  assert.deepEqual(await repo.loadContext(A, foreign.professionalId, own.serviceId, window), { found: false, missing: 'professional' })
  assert.deepEqual(await repo.loadContext(A, randomUUID(), own.serviceId, window), { found: false, missing: 'professional' })
  assert.deepEqual(await repo.loadContext(A, own.professionalId, foreign.serviceId, window), { found: false, missing: 'service' })
})

test('insert: a service removed since it was read (a change of business type, NA-01) is service_not_found', async () => {
  const agenda = await seedAgenda(app, A)
  await withTenant(app, A, (tx) => tx.delete(schema.service).where(eq(schema.service.id, agenda.serviceId)))
  assert.equal(await repo.insert(row(A, agenda, '10:00', '10:30')), 'service_not_found')
})

test('insert: waits for the service being archived at the same time, and then does not book it (NA-06)', async () => {
  const agenda = await seedAgenda(app, A)
  await owner.query('BEGIN')
  await owner.query('UPDATE service SET archived_at = now() WHERE id = $1', [agenda.serviceId])
  const booking = repo.insert(row(A, agenda, '10:00', '10:30'))
  // Long enough for the booking to reach the lock; it cannot finish before the archiving commits.
  const first = await Promise.race([booking, new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))])
  await owner.query('COMMIT')
  assert.equal(first, 'waiting')
  assert.equal(await booking, 'service_not_found')
})

test('insert: a confirmed appointment is created with its occupied time and creator', async () => {
  const agenda = await seedAgenda(app, A)
  const created = await repo.insert(row(A, agenda, '10:00', '10:30', { occupiedTo: at('10:45') }))
  assert.notEqual(created, 'taken')
  if (created === 'taken') return
  assert.equal(created.status, 'confirmed')
  const [stored] = await withTenant(app, A, (tx) => tx.select().from(schema.appointment).where(eq(schema.appointment.id, created.id)))
  assert.equal(stored!.createdBy, 'user-1')
  assert.deepEqual(stored!.occupiedTo, at('10:45'))
  assert.equal(await repo.insert(row(A, agenda, '10:30', '11:00')), 'taken')
})

test('insert: an overlapping expired hold is cancelled, with a history row, and the booking created', async () => {
  const agenda = await seedAgenda(app, A)
  const [hold] = await insert(A, agenda, '10:00', '10:30', { status: 'held', holdExpiresAt: at('07:59') })
  const created = await repo.insert(row(A, agenda, '10:00', '10:30'))
  assert.notEqual(created, 'taken')
  const [after] = await withTenant(app, A, (tx) => tx.select().from(schema.appointment).where(eq(schema.appointment.id, hold!.id)))
  assert.equal(after!.status, 'cancelled')
  const history = await withTenant(app, A, (tx) =>
    tx.select().from(schema.appointmentStatusChange).where(eq(schema.appointmentStatusChange.appointmentId, hold!.id)),
  )
  assert.equal(history.length, 1)
  assert.equal(history[0]!.fromStatus, 'held')
  assert.equal(history[0]!.toStatus, 'cancelled')
  assert.equal(history[0]!.actorId, HOLD_EXPIRY_ACTOR)
  assert.equal(history[0]!.reason, HOLD_EXPIRY_REASON)
})

test('insert: a live hold makes the booking taken and stays held', async () => {
  const agenda = await seedAgenda(app, A)
  const [hold] = await insert(A, agenda, '10:00', '10:30', { status: 'held', holdExpiresAt: at('08:10') })
  assert.equal(await repo.insert(row(A, agenda, '10:00', '10:30')), 'taken')
  const [after] = await withTenant(app, A, (tx) => tx.select().from(schema.appointment).where(eq(schema.appointment.id, hold!.id)))
  assert.equal(after!.status, 'held')
})

test('loadContext: an archived service is not found, a hidden one is bookable (NA-06)', async () => {
  const agenda = await seedAgenda(app, A)
  const services = makeServiceRepository(app)
  const load = () => repo.loadContext(A, agenda.professionalId, agenda.serviceId, window)
  await services.update(A, agenda.serviceId, { hidden: true })
  assert.equal((await load()).found, true)
  await services.update(A, agenda.serviceId, { archived: true })
  assert.deepEqual(await load(), { found: false, missing: 'service' })
  await services.update(A, agenda.serviceId, { archived: false })
  assert.equal((await load()).found, true)
})

const archive = (professionalId: string) => withTenant(app, A, (tx) => tx.update(schema.professional).set({ archivedAt: new Date() }).where(eq(schema.professional.id, professionalId)))

test('a professional who left the agenda is not found, also when they left after the context was read (NA-13)', async () => {
  const agenda = await seedAgenda(app, A)
  await insert(A, agenda, '10:00', '10:30', { status: 'held', holdExpiresAt: at('07:00') })
  await archive(agenda.professionalId)
  assert.deepEqual(await repo.loadContext(A, agenda.professionalId, agenda.serviceId, window), { found: false, missing: 'professional' })
  assert.equal(await repo.insert(row(A, agenda, '10:00', '10:30')), 'professional_not_found')
  // Nothing was written: the expired hold is still there.
  const [hold] = await withTenant(app, A, (tx) => tx.select().from(schema.appointment).where(eq(schema.appointment.professionalId, agenda.professionalId)))
  assert.equal(hold!.status, 'held')
})

// --- Concurrency (issue #4 criterion) ------------------------------------------------------------------

/** One pool of one connection per request, so the bookings really run at the same time in Postgres. */
async function concurrently<T>(n: number, run: (repo: ReturnType<typeof makeBookingRepository>, i: number) => Promise<T>): Promise<T[]> {
  const dbs = Array.from({ length: n }, () => createDb(APP_URL))
  try {
    return await Promise.all(dbs.map((db, i) => run(makeBookingRepository(db), i)))
  } finally {
    await Promise.all(dbs.map((db) => db.$client.end()))
  }
}

test('20 simultaneous bookings of the same slot create exactly one appointment', async () => {
  const agenda = await seedAgenda(app, A)
  const results = await concurrently(20, (r) => r.insert(row(A, agenda, '10:00', '10:30')))
  assert.equal(results.filter((r) => r !== 'taken').length, 1)
  assert.equal(results.filter((r) => r === 'taken').length, 19)
  const stored = await withTenant(app, A, (tx) => tx.select().from(schema.appointment).where(eq(schema.appointment.professionalId, agenda.professionalId)))
  assert.equal(stored.length, 1)
})

test('20 simultaneous bookings of staggered overlapping times never leave two overlapping', async () => {
  const agenda = await seedAgenda(app, A)
  // 30-minute appointments every 10 minutes from 10:00: each overlaps its neighbours.
  const minutes = (i: number) => new Date(at('10:00').getTime() + i * 10 * 60_000)
  await concurrently(20, (r, i) =>
    r.insert({ ...row(A, agenda, '10:00', '10:30'), startsAt: minutes(i), endsAt: minutes(i + 3), occupiedFrom: minutes(i), occupiedTo: minutes(i + 3) }),
  )
  const stored = await withTenant(app, A, (tx) =>
    tx.select().from(schema.appointment).where(eq(schema.appointment.professionalId, agenda.professionalId)).orderBy(schema.appointment.occupiedFrom),
  )
  assert.ok(stored.length >= 1)
  for (let i = 1; i < stored.length; i++) assert.ok(stored[i - 1]!.occupiedTo.getTime() <= stored[i]!.occupiedFrom.getTime(), 'two appointments overlap')
})

test('simultaneous bookings of the same time with two professionals both succeed', async () => {
  const [one, two] = [await seedAgenda(app, A), await seedAgenda(app, A)]
  const results = await concurrently(2, (r, i) => r.insert(row(A, i === 0 ? one : two, '10:00', '10:30')))
  assert.ok(results.every((r) => r !== 'taken'))
})
