// Integration test for the Postgres notification queue. Same setup as rls.test.ts (`pnpm test:db`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, createNotificationQueue, createTenantDirectory } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
// Two pools of one connection each: two independent workers.
const app = createDb(APP_URL)
const app2 = createDb(APP_URL)
const queue = createNotificationQueue(app)
const queue2 = createNotificationQueue(app2)
const tenants: string[] = []

const T0 = new Date('2026-11-28T10:00:00Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const LEASE = 60_000
const reminder = (key: string) => ({
  idempotencyKey: key,
  channel: 'email' as const,
  to: 'ana@example.com',
  subject: 'Recordatorio',
  text: 'Tu cita es mañana',
  html: '<p>Tu cita es mañana</p>',
  notBefore: T0,
})

/** A fresh organization (tenant) per test, so tests never see each other's messages. */
async function newTenant() {
  const id = `nq-${randomUUID()}`
  await owner.query('insert into organization (id, name, slug, created_at) values ($1, $1, $1, now())', [id])
  tenants.push(id)
  return id
}

before(() => owner.connect())

after(async () => {
  try {
    await owner.query('delete from notification where tenant_id = any($1)', [tenants])
    await owner.query('delete from organization where id = any($1)', [tenants])
  } finally {
    await owner.end()
    await app.$client.end()
    await app2.$client.end()
  }
})

const rows = async (tenantId: string) =>
  (await owner.query('select idempotency_key, status, attempts, next_attempt_at, locked_until, sent_at from notification where tenant_id = $1', [tenantId])).rows

test('idempotency: the same key in a tenant creates one message and returns it again; other tenants are independent', async () => {
  const a = await newTenant()
  const b = await newTenant()
  const first = await queue.enqueue(a, reminder('appt-1:reminder-24h'))
  const again = await queue.enqueue(a, { ...reminder('appt-1:reminder-24h'), subject: 'changed' })
  const other = await queue.enqueue(b, reminder('appt-1:reminder-24h'))
  assert.equal(first.created, true)
  assert.equal(again.created, false)
  assert.equal(again.notification.id, first.notification.id)
  assert.equal(again.notification.subject, 'Recordatorio')
  assert.equal(other.created, true)
  assert.notEqual(other.notification.id, first.notification.id)
  assert.equal((await rows(a)).length, 1)
  assert.equal(first.notification.status, 'pending')
  assert.equal(first.notification.attempts, 0)
})

test('queued send: a claim leases due messages, so no second claim gets them until the lease expires', async () => {
  const t = await newTenant()
  const { notification } = await queue.enqueue(t, reminder('k'))
  assert.deepEqual(await queue.claimDue(t, { now: at(-1), limit: 10, leaseMs: LEASE, maxAttempts: 5 }), [], 'not due before notBefore')

  const [claimed] = await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(claimed?.id, notification.id)
  assert.equal(claimed?.status, 'processing')
  assert.equal(claimed?.attempts, 1)
  assert.equal(claimed?.to, 'ana@example.com')
  assert.deepEqual(await queue2.claimDue(t, { now: at(LEASE - 1), limit: 10, leaseMs: LEASE, maxAttempts: 5 }), [])

  // The first worker died: once its lease expires the message is due again, as a new attempt.
  const [reclaimed] = await queue2.claimDue(t, { now: at(LEASE), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(reclaimed?.attempts, 2)
  // A late result from the dead worker must not overwrite the newer attempt.
  await queue.recordAttempt(t, notification.id, 1, [{ provider: 'resend', outcome: 'sent', at: at(LEASE + 1) }], { status: 'sent' })
  const [row] = await rows(t)
  assert.equal(row.status, 'processing')
  assert.equal(row.attempts, 2)
})

test('renewing a lease right before a send works only while this attempt still holds the message', async () => {
  const t = await newTenant()
  const { notification } = await queue.enqueue(t, reminder('k'))
  await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  // Lease expired but nobody reclaimed it yet: the holder may renew, and then nobody can reclaim it.
  assert.equal(await queue.renewLease(t, notification.id, 1, { now: at(LEASE + 1), leaseMs: LEASE }), true)
  assert.deepEqual(await queue2.claimDue(t, { now: at(LEASE + 2), limit: 10, leaseMs: LEASE, maxAttempts: 5 }), [])
  // Once another run reclaimed it, the old attempt can no longer renew (and must not send).
  await queue2.claimDue(t, { now: at(3 * LEASE), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(await queue.renewLease(t, notification.id, 1, { now: at(3 * LEASE), leaseMs: LEASE }), false)
  assert.equal(await queue2.renewLease(t, notification.id, 2, { now: at(3 * LEASE), leaseMs: LEASE }), true)
  const other = await newTenant()
  assert.equal(await queue2.renewLease(other, notification.id, 2, { now: at(3 * LEASE), leaseMs: LEASE }), false, 'other tenant')
})

test('a message whose worker keeps dying is failed once its last attempt expires, not reclaimed forever', async () => {
  const t = await newTenant()
  await queue.enqueue(t, reminder('k'))
  for (let i = 0; i < 3; i++) {
    const claimed = await queue.claimDue(t, { now: at(i * LEASE), limit: 10, leaseMs: LEASE, maxAttempts: 3 })
    assert.equal(claimed.length, 1, `attempt ${i + 1} is claimed`)
  }
  assert.deepEqual(await queue.claimDue(t, { now: at(3 * LEASE), limit: 10, leaseMs: LEASE, maxAttempts: 3 }), [])
  const [row] = await rows(t)
  assert.equal(row.status, 'failed')
  assert.equal(row.attempts, 3)
  assert.equal(row.locked_until, null)
})

test('two workers claiming at the same time never get the same message', async () => {
  const t = await newTenant()
  for (let i = 0; i < 30; i++) await queue.enqueue(t, reminder(`k${i}`))
  const runs = await Promise.all([1, 2, 3, 4].map((i) => (i % 2 ? queue : queue2).claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })))
  const ids = runs.flat().map((n) => n.id)
  assert.equal(new Set(ids).size, ids.length, 'a message was claimed twice')
  assert.equal(ids.length, 30)
})

test('a worker skips messages another worker has locked instead of waiting for them (SKIP LOCKED)', { timeout: 5_000 }, async () => {
  const t = await newTenant()
  const { notification: locked } = await queue.enqueue(t, reminder('locked'))
  const { notification: free } = await queue.enqueue(t, reminder('free'))
  const other = new pg.Client({ connectionString: APP_URL })
  await other.connect()
  try {
    await other.query('begin')
    await other.query("select set_config('app.tenant_id', $1, true)", [t])
    await other.query('select id from notification where id = $1 for update', [locked.id])
    const claimed = await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
    assert.deepEqual(claimed.map((n) => n.id), [free.id])
  } finally {
    await other.query('rollback')
    await other.end()
  }
})

test('delivery log: every provider try of an attempt is logged and the message is marked sent', async () => {
  const t = await newTenant()
  const { notification } = await queue.enqueue(t, reminder('k'))
  await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  await queue.recordAttempt(
    t,
    notification.id,
    1,
    [
      { provider: 'resend', outcome: 'failed', error: 'Resend rejected the email: HTTP 503', at: at(1) },
      { provider: 'smtp', outcome: 'sent', at: at(2) },
    ],
    { status: 'sent' },
  )
  const [row] = await rows(t)
  assert.equal(row.status, 'sent')
  assert.equal(row.locked_until, null)
  assert.ok(row.sent_at instanceof Date)
  const log = await owner.query(
    'select tenant_id, attempt, provider, outcome, error, attempted_at from notification_delivery where notification_id = $1 order by attempted_at',
    [notification.id],
  )
  assert.deepEqual(log.rows, [
    { tenant_id: t, attempt: 1, provider: 'resend', outcome: 'failed', error: 'Resend rejected the email: HTTP 503', attempted_at: at(1) },
    { tenant_id: t, attempt: 1, provider: 'smtp', outcome: 'sent', error: null, attempted_at: at(2) },
  ])
})

test('retry with backoff: a failed attempt is due again only at its next attempt time, and a final failure is terminal', async () => {
  const t = await newTenant()
  const { notification } = await queue.enqueue(t, reminder('k'))
  await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  const failed = [{ provider: 'resend', outcome: 'failed' as const, error: 'down', at: T0 }]
  await queue.recordAttempt(t, notification.id, 1, failed, { status: 'pending', nextAttemptAt: at(120_000) })
  const [pending] = await rows(t)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.locked_until, null)
  assert.deepEqual(pending.next_attempt_at, at(120_000))

  assert.deepEqual(await queue.claimDue(t, { now: at(119_999), limit: 10, leaseMs: LEASE, maxAttempts: 5 }), [])
  const [retry] = await queue.claimDue(t, { now: at(120_000), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(retry?.attempts, 2)
  await queue.recordAttempt(t, notification.id, 2, failed, { status: 'failed' })
  assert.equal((await rows(t))[0].status, 'failed')
  assert.deepEqual(await queue.claimDue(t, { now: at(365 * 86_400_000), limit: 10, leaseMs: LEASE, maxAttempts: 5 }), [])
  const log = await owner.query('select attempt from notification_delivery where notification_id = $1 order by attempt', [notification.id])
  assert.deepEqual(log.rows.map((r) => r.attempt), [1, 2])
})

test('a provider pin set by an uncertain attempt comes back with the message and is never cleared by a later one', async () => {
  const t = await newTenant()
  const { notification } = await queue.enqueue(t, reminder('pin'))
  assert.equal(notification.pinnedProvider, null)
  await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  const failed = [{ provider: 'resend:p1', outcome: 'failed' as const, error: 'timeout', at: T0 }]
  await queue.recordAttempt(t, notification.id, 1, failed, { status: 'pending', nextAttemptAt: at(60_000), pinProvider: 'resend:p1' })
  const [second] = await queue.claimDue(t, { now: at(60_000), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(second?.pinnedProvider, 'resend:p1')
  await queue.recordAttempt(t, notification.id, 2, failed, { status: 'pending', nextAttemptAt: at(120_000) })
  const [third] = await queue.claimDue(t, { now: at(120_000), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(third?.pinnedProvider, 'resend:p1')
})

test('an attempt that dies while sending through a provider leaves the message pinned to it on the next claim', async () => {
  const t = await newTenant()
  const { notification } = await queue.enqueue(t, reminder('in-flight'))
  await queue.claimDue(t, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.equal(await queue.renewLease(t, notification.id, 1, { now: T0, leaseMs: LEASE, sendingThrough: 'resend:a:v1' }), true)
  // The worker dies; after the lease, another run claims it.
  const [reclaimed] = await queue.claimDue(t, { now: at(LEASE + 1), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.deepEqual([reclaimed?.attempts, reclaimed?.pinnedProvider], [2, 'resend:a:v1'])
  // An attempt that records its result clears the mark: a clear failure leaves the message unpinned.
  const other = (await queue.enqueue(t, reminder('clear'))).notification
  await queue.claimDue(t, { now: at(LEASE + 2), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  await queue.renewLease(t, other.id, 1, { now: at(LEASE + 2), leaseMs: LEASE, sendingThrough: 'smtp:b:v1' })
  await queue.recordAttempt(t, other.id, 1, [{ provider: 'smtp:b:v1', outcome: 'failed', error: 'refused', at: at(LEASE + 2) }], { status: 'pending', nextAttemptAt: at(LEASE + 3) })
  const [again] = await queue.claimDue(t, { now: at(LEASE + 3), limit: 10, leaseMs: LEASE, maxAttempts: 5 })
  assert.deepEqual([again?.id, again?.pinnedProvider], [other.id, null])
})

test('tenant isolation: a tenant never claims or logs against another tenant messages', async () => {
  const a = await newTenant()
  const b = await newTenant()
  const { notification } = await queue.enqueue(a, reminder('k'))
  assert.deepEqual(await queue.claimDue(b, { now: T0, limit: 10, leaseMs: LEASE, maxAttempts: 5 }), [])
  await assert.rejects(queue.recordAttempt(b, notification.id, 1, [{ provider: 'resend', outcome: 'sent', at: T0 }], { status: 'sent' }))
  assert.equal((await rows(a))[0].status, 'pending')
})

test('the tenant directory lists organizations through the app role', async () => {
  const t = await newTenant()
  const ids = await createTenantDirectory(app).listTenantIds()
  assert.ok(ids.includes(t))
})
