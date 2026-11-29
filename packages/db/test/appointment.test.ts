// Integration test: needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`,
// `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { eq, sql } from 'drizzle-orm'
import pg from 'pg'
import { createDb, makeAppointmentRepository, schema, withTenant } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

// Fresh tenants per run: history rows are append-only, so earlier runs never interfere.
const A = `tenant-a-${randomUUID()}`
const B = `tenant-b-${randomUUID()}`
const owner = new pg.Client({ connectionString: OWNER_URL })
// Two pools of one connection each, so two transitions can really run at the same time.
const app = createDb(APP_URL)
const app2 = createDb(APP_URL)
const repo = makeAppointmentRepository(app)
const repo2 = makeAppointmentRepository(app2)

before(async () => {
  await owner.connect()
})

after(async () => {
  // Test cleanup only: replica mode skips the append-only trigger (superuser maintenance path).
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM appointment_status_change WHERE tenant_id = ANY($1)', [[A, B]])
  await owner.query('DELETE FROM appointment WHERE tenant_id = ANY($1)', [[A, B]])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
  await app2.$client.end()
})

async function newAppointment(tenantId: string, status = 'pending') {
  const [row] = await withTenant(app, tenantId, (tx) =>
    tx
      .insert(schema.appointment)
      .values({ tenantId, status: status as 'pending', startsAt: new Date('2026-12-01T14:00:00Z'), endsAt: new Date('2026-12-01T14:30:00Z') })
      .returning({ id: schema.appointment.id }),
  )
  return row!.id
}

const history = (tenantId: string, appointmentId: string) =>
  withTenant(app, tenantId, (tx) =>
    tx.select().from(schema.appointmentStatusChange).where(eq(schema.appointmentStatusChange.appointmentId, appointmentId)),
  )

// Drizzle wraps the Postgres error; the trigger's message is on `cause`.
const appendOnly = (err: unknown) => /append-only/.test(String((err as { cause?: Error }).cause?.message))

const change = (appointmentId: string, over: Partial<Parameters<typeof repo.applyTransition>[0]> = {}) => ({
  tenantId: A,
  appointmentId,
  from: 'pending' as const,
  to: 'confirmed' as const,
  actorId: 'user-1',
  reason: 'Confirmed by phone',
  changedAt: new Date('2026-11-28T15:00:00.000Z'),
  ...over,
})

test('applying a transition changes the status and records who, when and why in the history', async () => {
  const id = await newAppointment(A)
  assert.equal(await repo.applyTransition(change(id)), true)
  assert.equal(await repo.findStatus(A, id), 'confirmed')
  const rows = await history(A, id)
  assert.equal(rows.length, 1)
  assert.deepEqual(
    { tenantId: rows[0]!.tenantId, from: rows[0]!.fromStatus, to: rows[0]!.toStatus, actorId: rows[0]!.actorId, reason: rows[0]!.reason, changedAt: rows[0]!.changedAt.toISOString() },
    { tenantId: A, from: 'pending', to: 'confirmed', actorId: 'user-1', reason: 'Confirmed by phone', changedAt: '2026-11-28T15:00:00.000Z' },
  )
})

test('a transition from a stale status writes nothing: no status change, no history row', async () => {
  const id = await newAppointment(A, 'confirmed')
  assert.equal(await repo.applyTransition(change(id)), false)
  assert.equal(await repo.findStatus(A, id), 'confirmed')
  assert.deepEqual(await history(A, id), [])
})

test('the status change and its history row are one transaction: a failing history insert rolls the status back', async () => {
  const id = await newAppointment(A)
  // An empty reason violates the history check constraint, after the status UPDATE already ran.
  await assert.rejects(repo.applyTransition(change(id, { reason: '' })))
  assert.equal(await repo.findStatus(A, id), 'pending')
  assert.deepEqual(await history(A, id), [])
})

test('two concurrent transitions from the same state: exactly one applies', async () => {
  const id = await newAppointment(A)
  // Hold the row so both transitions are in flight at once, then release it.
  const lock = new pg.Client({ connectionString: OWNER_URL })
  await lock.connect()
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT 1 FROM appointment WHERE id = $1 FOR UPDATE', [id])
    const racing = Promise.all([repo.applyTransition(change(id, { actorId: 'first' })), repo2.applyTransition(change(id, { to: 'cancelled', actorId: 'second' }))])
    for (let i = 0; i < 100; i++) {
      const { rows } = await owner.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = 'saas_app' AND datname = current_database() AND wait_event_type = 'Lock'",
      )
      if (rows[0].n >= 2) break
      await new Promise((r) => setTimeout(r, 20))
    }
    await lock.query('COMMIT')
    const results = await racing
    assert.deepEqual(results.filter(Boolean).length, 1, `results: ${results}`)
    const rows = await history(A, id)
    assert.equal(rows.length, 1)
    assert.equal(await repo.findStatus(A, id), rows[0]!.toStatus)
  } finally {
    await lock.end()
  }
})

test('the history is append-only for the app role: UPDATE and DELETE are rejected', async () => {
  const id = await newAppointment(A)
  await repo.applyTransition(change(id))
  await assert.rejects(
    withTenant(app, A, (tx) => tx.update(schema.appointmentStatusChange).set({ reason: 'rewritten' }).where(eq(schema.appointmentStatusChange.appointmentId, id))),
    appendOnly,
  )
  await assert.rejects(
    withTenant(app, A, (tx) => tx.delete(schema.appointmentStatusChange).where(eq(schema.appointmentStatusChange.appointmentId, id))),
    appendOnly,
  )
  const rows = await history(A, id)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.reason, 'Confirmed by phone')
})

test('an appointment with history cannot be deleted (the audit log keeps its subject)', async () => {
  const id = await newAppointment(A)
  await repo.applyTransition(change(id))
  await assert.rejects(withTenant(app, A, (tx) => tx.delete(schema.appointment).where(eq(schema.appointment.id, id))))
  assert.equal(await repo.findStatus(A, id), 'confirmed')
})

test('tenants are isolated: another tenant neither sees nor moves the appointment', async () => {
  const id = await newAppointment(A)
  assert.equal(await repo.findStatus(B, id), undefined)
  assert.equal(await repo.applyTransition(change(id, { tenantId: B })), false)
  assert.equal(await repo.findStatus(A, id), 'pending')
  assert.deepEqual(await history(B, id), [])
})

test('a history row cannot point at an appointment of another tenant', async () => {
  const id = await newAppointment(A)
  await assert.rejects(
    withTenant(app, B, (tx) =>
      tx.insert(schema.appointmentStatusChange).values({ tenantId: B, appointmentId: id, fromStatus: 'pending', toStatus: 'cancelled', actorId: 'x', reason: 'planted' }),
    ),
  )
})

test('the database rejects unknown statuses', async () => {
  await assert.rejects(
    withTenant(app, A, (tx) =>
      tx.execute(sql`insert into appointment (tenant_id, status, starts_at, ends_at) values (${A}, 'archived', now(), now() + interval '1 hour')`),
    ),
  )
})
