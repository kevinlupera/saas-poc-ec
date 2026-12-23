// Fault-injection tests for the delivery guarantee in docs/notification-delivery.md (rows D1-D10).
// Real pieces: Postgres queue (@saas/db), the worker (@saas/core), the Resend and SMTP adapters, Mailpit.
// Fake: Resend's HTTP API, in process, with its documented idempotency rules.
// Needs `docker compose up -d`, migrations and the app role, like packages/db (`pnpm test:db`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { makeProcessNotifications, type NotificationQueue, type NotificationSender } from '@saas/core'
import { createDb, createNotificationQueue } from '@saas/db'
import { createNotifications, resendNotificationSender, smtpNotificationSender } from '../src/adapters/notification-sender.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'
const MAILPIT = process.env.MAILPIT ?? 'http://localhost:8025'
const SMTP_HOST = process.env.NITRO_SMTP_HOST ?? 'localhost'
const SMTP_PORT = Number(process.env.NITRO_SMTP_PORT ?? 1025)

const owner = createDb(OWNER_URL)
const app = createDb(APP_URL)
const queue = createNotificationQueue(app)
const tenants: string[] = []

const T0 = new Date('2026-11-28T10:00:00Z')
const LEASE = 60_000
const policy = { baseDelayMs: 60_000, maxDelayMs: 600_000, maxAttempts: 3 }
const at = (ms: number) => new Date(T0.getTime() + ms)
/** Long enough after `ms` for any lease or backoff taken at `ms` to be over. */
const later = (ms: number) => ms + LEASE + policy.maxDelayMs

const never = new Promise<never>(() => {})
/** Runs whose worker "died" mid-send: they never settle and are never awaited. */
const abandoned: Promise<unknown>[] = []
const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')

/**
 * POST https://api.resend.com/emails with the rules of https://resend.com/docs/dashboard/emails/idempotency-keys:
 * a sent key replays the first answer with `idempotent-replayed: true`; a key still in flight is
 * `409 concurrent_idempotent_requests`; a key reused with another body is `409 invalid_idempotent_request`;
 * a failed request is not stored. `next` scripts what the next request does.
 */
function fakeResend() {
  type Entry = { body: string; id: string; done: boolean }
  const keys = new Map<string, Entry>()
  const sent: string[] = [] // subjects, one per email that really went out
  const replayed: string[] = []
  let next: 'ok' | 'down' | 'send-then-lose-answer' | 'stay-in-flight' | 'send-then-time-out' | 'time-out-unsent' = 'ok'
  const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })

  async function fetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
    const mode = next
    next = 'ok'
    const body = String(init?.body)
    const key = new Headers(init?.headers).get('idempotency-key')
    // Unreachable: the request never went out, a clear failure (a 5xx is uncertain: Resend may have taken it).
    if (mode === 'down') throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
    if (mode === 'time-out-unsent') throw timeoutError()
    const seen = key ? keys.get(key) : undefined
    if (seen && seen.body !== body) return json(409, { name: 'invalid_idempotent_request' })
    if (seen && !seen.done) return json(409, { name: 'concurrent_idempotent_requests' })
    if (seen) {
      replayed.push(key!)
      return json(200, { id: seen.id }, { 'idempotent-replayed': 'true' })
    }
    const entry: Entry = { body, id: randomUUID(), done: false }
    if (key) keys.set(key, entry)
    if (mode === 'stay-in-flight') return never
    entry.done = true
    sent.push(JSON.parse(body).subject)
    if (mode === 'send-then-lose-answer') return never // the worker dies before the answer arrives
    if (mode === 'send-then-time-out') throw timeoutError()
    return json(200, { id: entry.id })
  }
  /** The request left in flight by `stay-in-flight` completes at Resend. */
  const finishInFlight = () => {
    for (const entry of keys.values()) {
      if (!entry.done) {
        entry.done = true
        sent.push(JSON.parse(entry.body).subject)
      }
    }
  }
  /** Requests Resend received so far, settled or not. */
  const received = () => keys.size
  return { fetch, sent, replayed, finishInFlight, received, set next(mode: typeof next) { next = mode } }
}

/** Emails Mailpit received with this exact subject: the external count for the SMTP path. */
async function mailpitCount(subject: string) {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`)
  assert.equal(res.ok, true, `Mailpit search failed: HTTP ${res.status}`)
  return ((await res.json()) as { messages_count: number }).messages_count
}

/** The queue, except that the worker "dies" (the run rejects) at the given step, once. */
function dyingQueue(step: 'renewLease' | 'recordAttempt'): NotificationQueue {
  let died = false
  const die = () => {
    if (died) return false
    died = true
    return true
  }
  return {
    ...queue,
    renewLease: (...args) => (step === 'renewLease' && die() ? Promise.reject(new Error('worker died')) : queue.renewLease(...args)),
    recordAttempt: (...args) => (step === 'recordAttempt' && die() ? Promise.reject(new Error('worker died')) : queue.recordAttempt(...args)),
  }
}

async function setup(t: { mock: { method: (o: object, m: string, f: unknown) => unknown } }) {
  const tenantId = `nd-${randomUUID()}`
  await owner.$client.query('insert into organization (id, name, slug, created_at) values ($1, $1, $1, now())', [tenantId])
  tenants.push(tenantId)
  const subject = `Reminder ${randomUUID()}`
  await queue.enqueue(tenantId, { idempotencyKey: 'appt-1:reminder-24h', channel: 'email', to: 'ana@example.com', subject, text: 'Tomorrow', html: '<p>Tomorrow</p>', notBefore: T0 })
  const resend = fakeResend()
  t.mock.method(globalThis, 'fetch', (url: string | URL | Request, init?: RequestInit) =>
    String(url).startsWith('https://api.resend.com/') ? resend.fetch(url, init) : fetch.call(globalThis, url, init))
  const senders: NotificationSender[] = [
    resendNotificationSender({ apiKey: 're_test', from: 'Citas <no-reply@example.com>' }),
    smtpNotificationSender({ host: SMTP_HOST, port: SMTP_PORT, from: 'Citas <no-reply@example.com>' }),
  ]
  // The clock moves 1 ms per read, so the deliveries of one attempt keep their order in the log.
  const run = (ms: number, q: NotificationQueue = queue) => {
    let tick = 0
    return makeProcessNotifications({ queue: q, tenants: { listTenantIds: async () => [tenantId] }, senders: { email: senders }, retry: policy, leaseMs: LEASE, now: () => at(ms + tick++) })()
  }
  const row = async () =>
    (await owner.$client.query('select status, attempts from notification where tenant_id = $1', [tenantId])).rows[0] as { status: string; attempts: number }
  const log = async () =>
    (await owner.$client.query('select attempt, provider, outcome, error from notification_delivery where tenant_id = $1 order by attempted_at, id', [tenantId])).rows
  /** Every email that went out for this notification, counted outside the worker. */
  const emails = async () => resend.sent.filter((s) => s === subject).length + (await mailpitCount(subject))
  return { tenantId, subject, resend, run, row, log, emails }
}

// The real fetch, kept before any test mocks it (Mailpit is reached through it).
const fetch = globalThis.fetch

after(async () => {
  try {
    await owner.$client.query('delete from notification where tenant_id = any($1)', [tenants])
    await owner.$client.query('delete from organization where id = any($1)', [tenants])
  } finally {
    await owner.$client.end()
    await app.$client.end()
  }
})

before(async () => {
  assert.equal((await fetch(`${MAILPIT}/api/v1/messages?limit=1`)).ok, true, 'Mailpit is not running (docker compose up -d)')
})

test('baseline: one run sends one email through Resend', async (t) => {
  const s = await setup(t)
  assert.deepEqual(await s.run(0), { sent: 1, retrying: 0, failed: 0 })
  assert.deepEqual(await s.row(), { status: 'sent', attempts: 1 })
  assert.equal(await s.emails(), 1)
})

test('D1: a worker that dies after the claim and before any send: the next attempt sends once', async (t) => {
  const s = await setup(t)
  await assert.rejects(s.run(0, dyingQueue('renewLease')), /worker died/)
  assert.equal(await s.emails(), 0)
  assert.deepEqual(await s.run(later(0)), { sent: 1, retrying: 0, failed: 0 })
  assert.deepEqual(await s.row(), { status: 'sent', attempts: 2 })
  assert.equal(await s.emails(), 1)
})

test('D2: a worker that dies while Resend sends: the next attempt is replayed, not sent again', async (t) => {
  const s = await setup(t)
  s.resend.next = 'send-then-lose-answer'
  abandoned.push(s.run(0)) // never settles: the worker is gone
  await waitFor(() => s.resend.sent.length === 1)
  assert.deepEqual(await s.run(later(0)), { sent: 1, retrying: 0, failed: 0 })
  assert.equal(s.resend.replayed.length, 1)
  assert.equal(await s.emails(), 1)
})

test('D3: a request still in flight at Resend makes the next attempt wait, never fall back to SMTP', async (t) => {
  const s = await setup(t)
  s.resend.next = 'stay-in-flight'
  abandoned.push(s.run(0))
  // The request must be at Resend before the lease runs out, as in production (the lease covers the send).
  await waitFor(() => s.resend.received() === 1)
  assert.deepEqual(await s.run(later(0)), { sent: 0, retrying: 1, failed: 0 }) // 409 concurrent: uncertain
  assert.equal(await mailpitCount(s.subject), 0)
  s.resend.finishInFlight()
  assert.deepEqual(await s.run(later(later(0))), { sent: 1, retrying: 0, failed: 0 })
  assert.equal(s.resend.replayed.length, 1)
  assert.equal(await s.emails(), 1)
  assert.deepEqual((await s.log()).map((d) => [d.attempt, d.provider, d.outcome]), [
    [2, 'resend', 'failed'],
    [3, 'resend', 'sent'],
  ])
})

test('D4: a worker that dies after Resend accepted, before recording it: the next attempt is replayed', async (t) => {
  const s = await setup(t)
  await assert.rejects(s.run(0, dyingQueue('recordAttempt')), /worker died/)
  assert.equal(s.resend.sent.length, 1)
  assert.deepEqual(await s.run(later(0)), { sent: 1, retrying: 0, failed: 0 })
  assert.equal(s.resend.replayed.length, 1)
  assert.equal(await s.emails(), 1)
})

test('D5: a Resend timeout is retried on Resend with the same key, never on SMTP', async (t) => {
  const s = await setup(t)
  s.resend.next = 'send-then-time-out'
  assert.deepEqual(await s.run(0), { sent: 0, retrying: 1, failed: 0 })
  assert.equal(await mailpitCount(s.subject), 0)
  assert.deepEqual(await s.run(later(0)), { sent: 1, retrying: 0, failed: 0 })
  assert.equal(s.resend.replayed.length, 1)
  assert.equal(await s.emails(), 1)
  assert.match((await s.log())[0].error, /did not answer/)
})

test('D6: a clear Resend failure falls back to SMTP in the same attempt', async (t) => {
  const s = await setup(t)
  s.resend.next = 'down'
  assert.deepEqual(await s.run(0), { sent: 1, retrying: 0, failed: 0 })
  assert.equal(await mailpitCount(s.subject), 1)
  assert.equal(await s.emails(), 1)
  assert.deepEqual((await s.log()).map((d) => [d.provider, d.outcome]), [
    ['resend', 'failed'],
    ['smtp', 'sent'],
  ])
})

test('D7: a worker that dies after SMTP accepted sends the email once', { todo: 'known gap: SMTP has no idempotency, so the next attempt, pinned to SMTP, sends again (docs/notification-delivery.md)' }, async (t) => {
  const s = await setup(t)
  s.resend.next = 'down'
  await assert.rejects(s.run(0, dyingQueue('recordAttempt')), /worker died/)
  assert.equal(await mailpitCount(s.subject), 1)
  await s.run(later(0))
  assert.equal(await s.emails(), 1)
})

test('D9: an uncertain last attempt ends failed, and the delivery log says why', async (t) => {
  const s = await setup(t)
  let ms = 0
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    s.resend.next = 'time-out-unsent'
    await s.run(ms)
    ms = later(ms)
  }
  assert.deepEqual(await s.row(), { status: 'failed', attempts: policy.maxAttempts })
  assert.equal(await mailpitCount(s.subject), 0)
  const log = await s.log()
  assert.equal(log.length, policy.maxAttempts)
  for (const d of log) assert.deepEqual([d.provider, d.outcome], ['resend', 'failed'])
  assert.match(log.at(-1).error, /did not answer/)
})

test('wiring: with Resend configured there is no SMTP fallback, so a Resend failure is retried on Resend (D6 and D7 cannot happen)', async (t) => {
  const s = await setup(t)
  const { process } = createNotifications(app, {
    mail: { kind: 'resend', apiKey: 're_test', from: 'Citas <no-reply@example.com>' },
    retry: policy,
    leaseMs: LEASE,
    now: () => T0,
  })
  s.resend.next = 'down'
  await process()
  assert.deepEqual(await s.row(), { status: 'pending', attempts: 1 })
  assert.equal(await mailpitCount(s.subject), 0)
  assert.deepEqual((await s.log()).map((d) => [d.provider, d.outcome]), [['resend', 'failed']])
})

test('wiring: without Resend (local development) the only sender is SMTP', async (t) => {
  const s = await setup(t)
  const { process } = createNotifications(app, {
    mail: { kind: 'smtp', host: SMTP_HOST, port: SMTP_PORT, from: 'no-reply@localhost' },
    retry: policy,
    leaseMs: LEASE,
    now: () => T0,
  })
  await process()
  assert.deepEqual(await s.row(), { status: 'sent', attempts: 1 })
  assert.equal(s.resend.sent.length, 0)
  assert.equal(await mailpitCount(s.subject), 1)
})

test('wiring: enabled global providers (SA-17) replace the mail config, in their order, read at each run', async (t) => {
  const s = await setup(t)
  const tried: string[] = []
  let providers: NotificationSender[] = [
    { provider: 'primary', send: async () => (tried.push('primary'), Promise.reject(new Error('down'))) },
    { provider: 'fallback', send: async () => void tried.push('fallback') },
  ]
  const { process } = createNotifications(app, {
    mail: { kind: 'resend', apiKey: 're_test', from: 'Citas <no-reply@example.com>' },
    emailProviders: async () => ({ chain: providers }),
    retry: policy,
    leaseMs: LEASE,
    now: () => T0,
  })
  await process()
  assert.deepEqual(tried, ['primary', 'fallback'])
  assert.deepEqual(await s.row(), { status: 'sent', attempts: 1 })
  assert.equal(s.resend.sent.length, 0)
  // Both tries share the worker's fixed clock: compare the set, not the order of equal timestamps.
  assert.deepEqual((await s.log()).map((d) => `${d.provider}:${d.outcome}`).sort(), ['fallback:sent', 'primary:failed'])
  // None enabled any more: the next run uses the mail config again.
  providers = []
  await queue.enqueue(s.tenantId, { idempotencyKey: 'appt-1:after', channel: 'email', to: 'ana@example.com', subject: `${s.subject} after`, text: 'x', html: '<p>x</p>', notBefore: T0 })
  await process()
  assert.equal(s.resend.sent.length, 1)
})

test('wiring: an unreadable provider list skips the run; a message pinned to a turned-off provider still goes to it alone', async (t) => {
  const s = await setup(t)
  const tried: string[] = []
  let read: () => Promise<{ chain: NotificationSender[]; standby?: NotificationSender[] }> = async () => Promise.reject(new Error('db down'))
  const { process } = createNotifications(app, {
    mail: { kind: 'resend', apiKey: 're_test', from: 'Citas <no-reply@example.com>' },
    emailProviders: () => read(),
    retry: policy,
    leaseMs: LEASE,
    now: () => T0,
  })
  assert.deepEqual(await process(), { sent: 0, retrying: 0, failed: 0 })
  assert.deepEqual(await s.row(), { status: 'pending', attempts: 0 })
  assert.equal(s.resend.sent.length, 0)
  // Pinned to A (an earlier uncertain try); staff then turned A off and left B on.
  await owner.$client.query('UPDATE notification SET pinned_provider = $1 WHERE tenant_id = $2', ['resend:a:v1', s.tenantId])
  read = async () => ({
    chain: [{ provider: 'smtp:b:v1', send: async () => void tried.push('B') }],
    standby: [{ provider: 'resend:a:v1', send: async () => void tried.push('A') }],
  })
  await process()
  assert.deepEqual(tried, ['A'])
  assert.deepEqual(await s.row(), { status: 'sent', attempts: 1 })
})

test('D10: overlapping runs and batches that outlive their lease send every message once', async (t) => {
  const s = await setup(t)
  const subjects = [s.subject]
  for (let i = 1; i < 6; i++) {
    const subject = `${s.subject} #${i}`
    subjects.push(subject)
    await queue.enqueue(s.tenantId, { idempotencyKey: `appt-1:reminder-${i}`, channel: 'email', to: 'ana@example.com', subject, text: 'x', html: '<p>x</p>', notBefore: T0 })
  }
  // Each send takes 40 ms of real time and the lease is 60 ms of the worker's clock (which follows real
  // time), so later messages of a batch lose their lease while the batch is still running.
  const slow: NotificationSender = {
    provider: 'resend',
    async send(content, options) {
      await new Promise((r) => setTimeout(r, 40))
      await resendNotificationSender({ apiKey: 're_test', from: 'Citas <no-reply@example.com>' }).send(content, options)
    },
  }
  const started = performance.now()
  const worker = () =>
    // Many attempts: a slow machine loses more leases, and that must not turn into `failed`.
    makeProcessNotifications({ queue, tenants: { listTenantIds: async () => [s.tenantId] }, senders: { email: [slow] }, retry: { ...policy, maxAttempts: 100 }, leaseMs: 60, batchSize: 6, now: () => at(performance.now() - started) })()
  const runs = [worker()]
  await new Promise((r) => setTimeout(r, 70))
  runs.push(worker(), worker())
  await Promise.all(runs)
  while ((await worker()).sent > 0); // drain whatever a lost lease left behind
  for (const subject of subjects) assert.equal(s.resend.sent.filter((x) => x === subject).length, 1, subject)
  assert.equal(s.resend.replayed.length, 0)
  const statuses = (await owner.$client.query('select status from notification where tenant_id = $1', [s.tenantId])).rows.map((r) => r.status)
  assert.deepEqual(statuses, Array(6).fill('sent'))
})

async function waitFor(check: () => boolean | Promise<boolean>, ms = 2_000) {
  const until = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > until) throw new Error('condition not met in time')
    await new Promise((r) => setTimeout(r, 10))
  }
}
