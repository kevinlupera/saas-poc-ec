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
import type { NotificationSender } from '../ports/out/notification-sender.ts'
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

/** In-memory queue: the real one (Postgres) is tested in packages/db. */
function memoryQueue() {
  const messages: Notification[] = []
  const recorded: { tenantId: string; id: string; attempt: number; deliveries: DeliveryAttempt[]; result: AttemptResult }[] = []
  const claims: string[] = []
  const queue: NotificationQueue = {
    async enqueue(tenantId, input) {
      const existing = messages.find((m) => m.tenantId === tenantId && m.idempotencyKey === input.idempotencyKey)
      if (existing) return { notification: existing, created: false }
      const { notBefore, ...content } = input
      const notification: Notification = { ...content, id: `n${messages.length + 1}`, tenantId, status: 'pending', attempts: 0, nextAttemptAt: notBefore ?? NOW }
      messages.push(notification)
      return { notification, created: true }
    },
    async claimDue(tenantId, { now, limit }) {
      claims.push(tenantId)
      const due = messages.filter((m) => m.tenantId === tenantId && m.status === 'pending' && m.nextAttemptAt <= now).slice(0, limit)
      for (const m of due) Object.assign(m, { status: 'processing', attempts: m.attempts + 1 })
      return due.map((m) => ({ ...m }))
    },
    async recordAttempt(tenantId, id, attempt, deliveries, result) {
      recorded.push({ tenantId, id, attempt, deliveries, result })
      const m = messages.find((x) => x.id === id)!
      m.status = result.status
      if (result.status === 'pending') m.nextAttemptAt = result.nextAttemptAt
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

test('a worker without a sender for a channel is a configuration error', () => {
  const { queue } = memoryQueue()
  assert.throws(() => makeProcessNotifications({ queue, tenants: tenants(), senders: { email: [] } }), /sender/)
})
