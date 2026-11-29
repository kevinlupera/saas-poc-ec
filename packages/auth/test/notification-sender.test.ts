import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { EmailMessage } from '../src/adapters/email.ts'
import { emailNotificationSender, resendNotificationSender } from '../src/adapters/notification-sender.ts'

const content = { to: 'ana@example.com', subject: 'Recordatorio', text: 'Tu cita es mañana', html: '<p>Tu cita es mañana</p>' }

test('an email sender forwards the message to its transport under its provider name', async () => {
  const sent: EmailMessage[] = []
  const sender = emailNotificationSender('smtp', async (message) => {
    sent.push(message)
  })
  await sender.send(content)
  assert.equal(sender.provider, 'smtp')
  assert.deepEqual(sent, [content])
})

test('an email sender rejects when its transport fails, so the worker can fall back', async () => {
  const sender = emailNotificationSender('smtp', async () => {
    throw new Error('connection refused')
  })
  await assert.rejects(sender.send(content), /connection refused/)
})

test('the Resend sender uses the existing Resend transport', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{"message":"down"}', { status: 503 }))
  const sender = resendNotificationSender({ apiKey: 're_secret', from: 'a@b.co' })
  assert.equal(sender.provider, 'resend')
  await assert.rejects(sender.send(content), /HTTP 503/)
  assert.equal(fetch.mock.callCount(), 1)
})
