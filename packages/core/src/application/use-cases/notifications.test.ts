import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  AttemptResult,
  DeliveryAttempt,
  NewNotification,
  Notification,
  NotificationContent,
  NotificationQueue,
} from '../ports/out/notification-queue.ts'
import { DeliveryUncertainError, type NotificationSender } from '../ports/out/notification-sender.ts'
import { InvalidNotificationError, makeEnqueueNotification } from './enqueue-notification.ts'
import { makeProcessNotifications } from './process-notifications.ts'

const NOW = new Date('2026-11-28T10:00:00Z')
const policy = { baseDelayMs: 60_000, maxDelayMs: 600_000, maxAttempts: 3 }
const reminder = (key: string): NewNotification => ({
  idempotencyKey: key,
  channel: 'email',
  to: 'ana@example.com',
  subject: 'Recordatorio',
  text: 'Tu cita es mañana',
  html: '<p>Tu cita es mañana</p>',
})

/** In-memory queue with the port's lease semantics: the real one (Postgres) is tested in packages/db. */
function memoryQueue() {
  const messages: (Notification & { lockedUntil?: Date; sendingThrough?: string | null })[] = []
  const recorded: { tenantId: string; id: string; attempt: number; deliveries: DeliveryAttempt[]; result: AttemptResult }[] = []
  const claims: string[] = []
  const queue: NotificationQueue = {
    async enqueue(tenantId, input) {
      const existing = messages.find((m) => m.tenantId === tenantId && m.idempotencyKey === input.idempotencyKey)
      if (existing) return { notification: existing, created: false }
      const { notBefore, ...content } = input
      const notification: Notification = { ...content, id: `n${messages.length + 1}`, tenantId, status: 'pending', attempts: 0, nextAttemptAt: notBefore ?? NOW, pinnedProvider: null }
      messages.push(notification)
      return { notification, created: true }
    },
    async claimDue(tenantId, { now, limit, leaseMs, maxAttempts }) {
      claims.push(tenantId)
      const expired = (m: (typeof messages)[number]) => m.status === 'processing' && m.lockedUntil! <= now
      for (const m of messages) if (m.tenantId === tenantId && expired(m) && m.attempts >= maxAttempts) m.status = 'failed'
      const due = messages
        .filter((m) => m.tenantId === tenantId && ((m.status === 'pending' && m.nextAttemptAt <= now) || expired(m)))
        .slice(0, limit)
      for (const m of due) {
        Object.assign(m, { status: 'processing', attempts: m.attempts + 1, lockedUntil: new Date(now.getTime() + leaseMs) })
        m.pinnedProvider = m.pinnedProvider ?? m.sendingThrough ?? null
        m.sendingThrough = null
      }
      return due.map(({ lockedUntil: _, sendingThrough: __, ...m }) => ({ ...m }))
    },
    async renewLease(tenantId, id, attempt, { now, leaseMs, sendingThrough }) {
      const m = messages.find((x) => x.tenantId === tenantId && x.id === id && x.status === 'processing' && x.attempts === attempt)
      if (!m) return false
      m.lockedUntil = new Date(now.getTime() + leaseMs)
      if (sendingThrough !== undefined) m.sendingThrough = sendingThrough
      return true
    },
    async recordAttempt(tenantId, id, attempt, deliveries, result) {
      recorded.push({ tenantId, id, attempt, deliveries, result })
      const m = messages.find((x) => x.id === id)!
      if (m.status !== 'processing' || m.attempts !== attempt) return
      m.status = result.status
      m.sendingThrough = null
      if (result.status === 'pending') {
        m.nextAttemptAt = result.nextAttemptAt
        if (result.pinProvider) m.pinnedProvider = result.pinProvider
      }
    },
  }
  return { queue, messages, recorded, claims }
}

function sender(provider: string, fail?: string) {
  const sent: NotificationContent[] = []
  const s: NotificationSender = {
    provider,
    async send(content) {
      if (fail) throw new Error(fail)
      sent.push(content)
    },
  }
  return Object.assign(s, { sent })
}

const tenants = (...ids: string[]) => ({ listTenantIds: async () => ids })

function worker(queue: NotificationQueue, senders: NotificationSender[], tenantIds = ['t1']) {
  return makeProcessNotifications({ queue, tenants: tenants(...tenantIds), senders: { email: senders }, retry: policy, now: () => NOW })
}

test('enqueue: the same idempotency key in a tenant returns the existing message instead of a second one', async () => {
  const { queue, messages } = memoryQueue()
  const enqueue = makeEnqueueNotification(queue)
  const first = await enqueue('t1', reminder('appt-1:reminder-24h'))
  const again = await enqueue('t1', reminder('appt-1:reminder-24h'))
  assert.equal(first.created, true)
  assert.equal(again.created, false)
  assert.equal(again.notification.id, first.notification.id)
  assert.equal(messages.length, 1)
})

test('enqueue rejects a message without an idempotency key or recipient', async () => {
  const enqueue = makeEnqueueNotification(memoryQueue().queue)
  await assert.rejects(enqueue('t1', reminder('  ')), InvalidNotificationError)
  await assert.rejects(enqueue('t1', { ...reminder('k'), to: '' }), InvalidNotificationError)
  await assert.rejects(enqueue('', reminder('k')), InvalidNotificationError)
})

test('queued send: the worker sends due messages through the primary provider and logs the delivery', async () => {
  const { queue, messages, recorded } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('k1'))
  const primary = sender('resend')
  const fallback = sender('smtp')
  const summary = await worker(queue, [primary, fallback])()
  assert.deepEqual(summary, { sent: 1, retrying: 0, failed: 0 })
  assert.equal(primary.sent.length, 1)
  assert.equal(primary.sent[0]!.to, 'ana@example.com')
  assert.equal(fallback.sent.length, 0)
  assert.equal(messages[0]!.status, 'sent')
  assert.deepEqual(recorded[0]!.deliveries, [{ provider: 'resend', outcome: 'sent', at: NOW }])
  assert.equal(recorded[0]!.attempt, 1)
})

test('fallback: when the primary provider fails, the next one is tried in the same attempt and both are logged', async () => {
  const { queue, messages, recorded } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('k1'))
  const fallback = sender('smtp')
  const summary = await worker(queue, [sender('resend', 'Resend rejected the email: HTTP 503'), fallback])()
  assert.deepEqual(summary, { sent: 1, retrying: 0, failed: 0 })
  assert.equal(fallback.sent.length, 1)
  assert.equal(messages[0]!.status, 'sent')
  assert.deepEqual(recorded[0]!.deliveries, [
    { provider: 'resend', outcome: 'failed', error: 'Resend rejected the email: HTTP 503', at: NOW },
    { provider: 'smtp', outcome: 'sent', at: NOW },
  ])
})

test('retry with backoff: when every provider fails, the message is retried after the backoff delay', async () => {
  const { queue, messages, recorded } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('k1'))
  const summary = await worker(queue, [sender('resend', 'down'), sender('smtp', 'refused')])()
  assert.deepEqual(summary, { sent: 0, retrying: 1, failed: 0 })
  assert.equal(messages[0]!.status, 'pending')
  assert.equal(messages[0]!.nextAttemptAt.toISOString(), '2026-11-28T10:01:00.000Z')
  assert.deepEqual(recorded[0]!.deliveries.map((d) => [d.provider, d.outcome, d.error]), [
    ['resend', 'failed', 'down'],
    ['smtp', 'failed', 'refused'],
  ])
})

test('every attempt of a message sends the same idempotency key, so the provider can drop a repeat', async () => {
  const { queue } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('k1'))
  const keys: string[] = []
  const flaky: NotificationSender = {
    provider: 'resend',
    async send(_content, { idempotencyKey }) {
      keys.push(idempotencyKey)
      if (keys.length === 1) throw new Error('down')
    },
  }
  let now = NOW
  const run = makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [flaky] }, retry: policy, now: () => now })
  await run()
  now = new Date(NOW.getTime() + 60_000)
  assert.deepEqual(await run(), { sent: 1, retrying: 0, failed: 0 })
  assert.deepEqual(keys, ['notification/t1/n1', 'notification/t1/n1'])
})

test('an uncertain delivery is retried later on the same provider, never handed to the fallback', async () => {
  const { queue, messages, recorded } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('k1'))
  const uncertain: NotificationSender = {
    provider: 'resend',
    async send() {
      throw new DeliveryUncertainError('Resend did not answer in time')
    },
  }
  const fallback = sender('smtp')
  const summary = await worker(queue, [uncertain, fallback])()
  assert.deepEqual(summary, { sent: 0, retrying: 1, failed: 0 })
  assert.equal(fallback.sent.length, 0)
  assert.equal(messages[0]!.status, 'pending')
  assert.equal(messages[0]!.nextAttemptAt.toISOString(), '2026-11-28T10:01:00.000Z')
  assert.deepEqual(recorded[0]!.deliveries.map((d) => [d.provider, d.outcome, d.error]), [['resend', 'failed', 'Resend did not answer in time']])
})

test('retry with backoff: after the last allowed attempt fails, the message is failed for good', async () => {
  const { queue, messages, recorded } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('k1'))
  messages[0]!.attempts = policy.maxAttempts - 1
  const summary = await worker(queue, [sender('resend', 'down')])()
  assert.deepEqual(summary, { sent: 0, retrying: 0, failed: 1 })
  assert.equal(messages[0]!.status, 'failed')
  assert.deepEqual(recorded[0]!.result, { status: 'failed' })
  assert.equal(recorded[0]!.attempt, policy.maxAttempts)
})

test('the worker processes each tenant in its own claim and never mixes their messages', async () => {
  const { queue, recorded, claims } = memoryQueue()
  const enqueue = makeEnqueueNotification(queue)
  await enqueue('t1', reminder('k1'))
  await enqueue('t2', reminder('k1'))
  const summary = await worker(queue, [sender('resend')], ['t1', 't2', 't3'])()
  assert.deepEqual(summary, { sent: 2, retrying: 0, failed: 0 })
  assert.deepEqual(claims, ['t1', 't2', 't3'])
  assert.deepEqual(recorded.map((r) => r.tenantId), ['t1', 't2'])
})

test('a batch that outlives its lease is never sent twice by an overlapping run', async () => {
  const { queue, messages } = memoryQueue()
  const enqueue = makeEnqueueNotification(queue)
  for (let i = 1; i <= 5; i++) await enqueue('t1', reminder(`k${i}`))
  const sends: string[] = []
  const slow: NotificationSender = {
    provider: 'resend',
    async send(content) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      sends.push(content.subject)
    },
  }
  for (const m of messages) m.subject = m.idempotencyKey
  const run = () =>
    makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [slow] }, retry: policy, batchSize: 5, leaseMs: 250, now: () => new Date(NOW.getTime() + performance.now() - started) })()
  const started = performance.now()
  const a = run()
  await new Promise((resolve) => setTimeout(resolve, 300))
  const b = run()
  await Promise.all([a, b])
  assert.deepEqual(sends.toSorted(), ['k1', 'k2', 'k3', 'k4', 'k5'])
  assert.ok(messages.every((m) => m.status === 'sent'))
})

test('a worker without a sender for a channel is a configuration error', () => {
  const { queue } = memoryQueue()
  assert.throws(() => makeProcessNotifications({ queue, tenants: tenants(), senders: { email: [] } }), /sender/)
})

test('an uncertain delivery pins the message to that provider: later attempts never go to another one, even if the chain changed', async () => {
  const { queue, messages, recorded } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('appt-9:pinned'))
  let clock = NOW
  const uncertain: NotificationSender = { provider: 'resend:A', send: async () => Promise.reject(new DeliveryUncertainError('timeout')) }
  const backup = sender('smtp:B')
  const run = (chain: NotificationSender[], standby: NotificationSender[] = []) =>
    makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: chain }, standby: { email: standby }, retry: policy, now: () => clock })()
  await run([uncertain, backup])
  assert.equal(messages[0]!.pinnedProvider, 'resend:A')
  assert.deepEqual(backup.sent, [])
  // Staff turned A off and only B is in the chain: the message waits for A, it does not go through B.
  clock = new Date(NOW.getTime() + 10 * 60_000)
  await run([backup])
  assert.deepEqual(backup.sent, [])
  assert.match(recorded.at(-1)!.deliveries[0]!.error!, /not sent through another one/)
  // A is still known (standby, e.g. the mail config): the retry goes to A alone, with the same key.
  clock = new Date(NOW.getTime() + 60 * 60_000)
  const keys: string[] = []
  const recovered: NotificationSender = { provider: 'resend:A', send: async (_c, o) => void keys.push(o.idempotencyKey) }
  await run([backup], [recovered])
  assert.deepEqual([messages[0]!.status, keys, backup.sent], ['sent', [`notification/t1/${messages[0]!.id}`], []])
})

test('a worker that dies while sending leaves the message pinned to that provider: no other provider ever gets it', async () => {
  const { queue, messages } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('appt-9:crash'))
  let clock = NOW
  const crashing: NotificationSender = { provider: 'resend:A', send: async () => new Promise(() => {}) } // accepted; the worker dies
  const worker = (chain: NotificationSender[], standby: NotificationSender[] = []) =>
    makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: chain }, standby: { email: standby }, retry: policy, leaseMs: 60_000, now: () => clock })()
  worker([crashing, sender('smtp:B')]).catch(() => {}) // never settles: the worker is gone
  await new Promise((r) => setTimeout(r, 10))
  // Staff turn A off; after the lease, the next run reclaims the message.
  clock = new Date(NOW.getTime() + 2 * 60_000)
  const b = sender('smtp:B')
  const a = sender('resend:A')
  await worker([b], [a])
  assert.deepEqual([messages[0]!.pinnedProvider, b.sent.length, a.sent.length, messages[0]!.status], ['resend:A', 0, 1, 'sent'])
})

test('an uncertain delivery through a provider without idempotency (SMTP) is not retried: a retry would be a second copy', async () => {
  const { queue, messages } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('appt-9:smtp-uncertain'))
  let calls = 0
  const smtp: NotificationSender = { provider: 'smtp:B', idempotent: false, send: async () => (calls++, Promise.reject(new DeliveryUncertainError('cut after DATA'))) }
  const other = sender('resend:A')
  const summary = await makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [smtp, other] }, retry: policy, now: () => NOW })()
  assert.deepEqual([summary, calls, other.sent.length, messages[0]!.status], [{ sent: 0, retrying: 0, failed: 1 }, 1, 0, 'failed'])
})

test('a clear refusal clears the provider being tried, so a worker dying after it does not pin the message there', async () => {
  const { queue, messages } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('appt-9:clear-then-die'))
  let clock = NOW
  const refusing = sender('resend:A', 'HTTP 401')
  const dying: NotificationSender = { provider: 'resend:B', send: async () => new Promise(() => {}) }
  makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [refusing, dying] }, retry: policy, leaseMs: 60_000, now: () => clock })().catch(() => {})
  await new Promise((r) => setTimeout(r, 10))
  clock = new Date(NOW.getTime() + 2 * 60_000)
  const b = sender('resend:B')
  await makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [sender('resend:A', 'HTTP 401'), b] }, retry: policy, leaseMs: 60_000, now: () => clock })()
  // It died while B was sending: pinned to B (which may have sent), never to A, which refused.
  assert.deepEqual([messages[0]!.pinnedProvider, b.sent.length], ['resend:B', 1])
})

test('a worker that dies while sending through SMTP: the message is not sent again, as SMTP cannot tell a repeat', async () => {
  const { queue, messages } = memoryQueue()
  await makeEnqueueNotification(queue)('t1', reminder('appt-9:smtp-crash'))
  let clock = NOW
  const dying: NotificationSender = { provider: 'smtp:B', idempotent: false, send: async () => new Promise(() => {}) }
  makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [dying] }, retry: policy, leaseMs: 60_000, now: () => clock })().catch(() => {})
  await new Promise((r) => setTimeout(r, 10))
  clock = new Date(NOW.getTime() + 2 * 60_000)
  let calls = 0
  const smtp: NotificationSender = { provider: 'smtp:B', idempotent: false, send: async () => void calls++ }
  await makeProcessNotifications({ queue, tenants: tenants('t1'), senders: { email: [smtp] }, retry: policy, leaseMs: 60_000, now: () => clock })()
  assert.deepEqual([messages[0]!.status, calls], ['failed', 0])
})
