import assert from 'node:assert/strict'
import { createServer, type Socket } from 'node:net'
import { test } from 'node:test'
import { providerTester } from '../src/adapters/provider-senders.ts'

test('a test send answers within its limit, whatever the provider does', { timeout: 5_000 }, async () => {
  const sockets: Socket[] = []
  const silent = createServer((socket) => void sockets.push(socket)) // accepts, never greets
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  try {
    const port = String((silent.address() as { port: number }).port)
    const provider = { id: 'p1', kind: 'smtp' as const, channel: 'email' as const, name: 'S', settings: { host: '127.0.0.1', port, from: 'a@b.test' }, secrets: {}, credentialsVersion: 'v1' }
    const started = Date.now()
    const result = await providerTester.test(provider, 'ana@example.com', { limitMs: 300 })
    assert.deepEqual(result, { ok: false, error: 'The SMTP server could not be reached or did not answer as a mail server' })
    assert.ok(Date.now() - started < 2_000)
  } finally {
    for (const s of sockets) s.destroy()
    await new Promise((r) => silent.close(r))
  }
})

test('in the queue, a global SMTP provider that answers slowly line by line is cut off under the lease', { timeout: 5_000 }, async () => {
  const { providerEmailSender, QUEUE_SEND_DEADLINE_MS } = await import('../src/adapters/provider-senders.ts')
  // The default, used by the queue, leaves room under the worker's 5-minute lease.
  assert.ok(QUEUE_SEND_DEADLINE_MS <= 120_000)
  const timers: NodeJS.Timeout[] = []
  const drip = createServer((socket) => {
    timers.push(setInterval(() => socket.write('220-still greeting\r\n'), 50))
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => drip.listen(0, '127.0.0.1', resolve))
  try {
    const port = String((drip.address() as { port: number }).port)
    const provider = { id: 'p1', kind: 'smtp' as const, channel: 'email' as const, name: 'S', settings: { host: '127.0.0.1', port, from: 'a@b.test' }, secrets: {}, credentialsVersion: 'v1' }
    const started = Date.now()
    await assert.rejects(providerEmailSender(provider, { timeoutMs: 4_000, deadlineMs: 300 }).send({ to: 'ana@example.com', subject: 's', text: 't', html: 'h' }, { idempotencyKey: 'k' }))
    assert.ok(Date.now() - started < 2_000)
  } finally {
    for (const t of timers) clearInterval(t)
    drip.close()
  }
})
