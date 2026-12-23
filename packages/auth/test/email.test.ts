import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DeliveryUncertainError } from '@saas/core'
import { resendSender, smtpMayHaveDelivered, smtpSender } from '../src/adapters/email.ts'

const message = { to: 'ana@example.com', subject: 'Verifica tu email', text: 'link', html: '<p>link</p>' }

test('posts the message to the Resend API with the sender and bearer key, under a timeout', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{"id":"1"}', { status: 200 }))
  await resendSender({ apiKey: 're_secret', from: 'CitasSaaS <no-reply@example.com>' })(message)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, init] = fetch.mock.calls[0]!.arguments as [string, RequestInit]
  assert.equal(url, 'https://api.resend.com/emails')
  assert.equal(init.method, 'POST')
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer re_secret')
  assert.equal(new Headers(init.headers).has('idempotency-key'), false)
  assert.ok(init.signal instanceof AbortSignal)
  assert.deepEqual(JSON.parse(String(init.body)), { from: 'CitasSaaS <no-reply@example.com>', ...message })
})

test('an idempotency key goes in the Idempotency-Key header', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{"id":"1"}', { status: 200 }))
  await resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message, { idempotencyKey: 'notification/t1/n1' })
  const [, init] = fetch.mock.calls[0]!.arguments as [string, RequestInit]
  assert.equal(new Headers(init.headers).get('idempotency-key'), 'notification/t1/n1')
})

test('a non-2xx answer rejects without echoing the key, and is not an uncertain delivery', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"message":"invalid key"}', { status: 401 }))
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message), (error: Error) => {
    assert.match(error.message, /401/)
    assert.equal(error.message.includes('re_secret'), false)
    assert.equal(error instanceof DeliveryUncertainError, false)
    return true
  })
})

test('a 409 (same key still in flight, or reused) is an uncertain delivery', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"name":"concurrent_idempotent_requests"}', { status: 409 }))
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message, { idempotencyKey: 'k' }), DeliveryUncertainError)
})

test('a request that times out is an uncertain delivery: Resend may still send it', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  })
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message), DeliveryUncertainError)
})

test('a failure to connect stays a plain failure; a connection lost once the request went out is uncertain', async (t) => {
  const failWith = (code: string) => t.mock.method(globalThis, 'fetch', async () => Promise.reject(new TypeError('fetch failed', { cause: { code } })))
  failWith('ECONNREFUSED')
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message), (error: Error) => {
    assert.equal(error instanceof DeliveryUncertainError, false)
    return true
  })
  t.mock.restoreAll()
  failWith('CERT_HAS_EXPIRED')
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message), (error: Error) => !(error instanceof DeliveryUncertainError))
  t.mock.restoreAll()
  // A key fetch cannot put in a header (no network cause): nothing went out.
  t.mock.method(globalThis, 'fetch', async () => Promise.reject(new TypeError('Cannot convert argument to a ByteString')))
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message), (error: Error) => !(error instanceof DeliveryUncertainError))
  t.mock.restoreAll()
  failWith('ECONNRESET')
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message), DeliveryUncertainError)
})

test('a 5xx from Resend is uncertain: it may have taken the email before failing', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 502 }))
  await assert.rejects(resendSender({ apiKey: 're_secret', from: 'a@b.co' })(message, { idempotencyKey: 'k' }), DeliveryUncertainError)
})

test('D8: an SMTP server that never answers is given up on, so a send cannot outlive the worker lease', { timeout: 5_000 }, async () => {
  const { createServer } = await import('node:net')
  const sockets: import('node:net').Socket[] = []
  const silent = createServer((socket) => void sockets.push(socket)) // accepts, never greets
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const { port } = silent.address() as import('node:net').AddressInfo
  try {
    await assert.rejects(smtpSender({ host: '127.0.0.1', port, from: 'a@b.co', timeoutMs: 200 })(message), /greeting never received/i)
  } finally {
    for (const socket of sockets) socket.destroy()
    silent.close()
  }
})

test('verification link without a web callback returns to the web verification page', async () => {
  const { verificationLink } = await import('../src/auth.ts')
  const api = 'http://localhost:3001/api/auth/verify-email?token=t.k'
  assert.equal(new URL(verificationLink(`${api}&callbackURL=%2F`, 'http://localhost:3000')).searchParams.get('callbackURL'), 'http://localhost:3000/verificar-email')
  const own = `${api}&callbackURL=${encodeURIComponent('http://localhost:3000/verificar-email?x=1')}`
  assert.equal(new URL(verificationLink(own, 'http://localhost:3000')).searchParams.get('callbackURL'), 'http://localhost:3000/verificar-email?x=1')
  assert.equal(new URL(verificationLink(own, 'http://localhost:3000')).searchParams.get('token'), 't.k')
})

test('verification email escapes the link in HTML', async () => {
  const { verificationEmail } = await import('../src/auth.ts')
  const mail = verificationEmail('ana@example.com', 'http://a/x?t=1&c="<b>')
  assert.match(mail.html, /href="http:\/\/a\/x\?t=1&amp;c=&quot;&lt;b&gt;"/)
  assert.match(mail.text, /http:\/\/a\/x\?t=1&c="<b>/)
})

// Lambda freezes once the response is sent: a send that is not awaited can be lost.
async function authHooks() {
  const { createAuth } = await import('../src/auth.ts')
  const sent: string[] = []
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const auth = createAuth({
    db: {} as never,
    secret: 'x'.repeat(32),
    baseURL: 'http://localhost:3001',
    trustedOrigins: ['http://localhost:3000'],
    webOrigin: 'http://localhost:3000',
    mcpResource: 'http://localhost:3001/mcp',
    clientIpHeader: 'x-forwarded-for',
    sendEmail: async (message) => { await gate; sent.push(message.subject) },
  })
  return { options: auth.options, sent, release }
}

const settled = async (promise: Promise<unknown>) => {
  let done = false
  promise.then(() => (done = true), () => (done = true))
  await new Promise((resolve) => setTimeout(resolve, 10))
  return done
}

test('verification email resolves only after delivery', async () => {
  const { options, sent, release } = await authHooks()
  const user = { email: 'ana@example.com' } as never
  const pending = options.emailVerification!.sendVerificationEmail!({ user, url: 'http://localhost:3001/api/auth/verify-email?token=t', token: 't' })
  assert.equal(await settled(pending), false)
  release()
  await pending
  assert.equal(sent.length, 1)
})

test('sign-up with an existing email waits for one notice, like a new sign-up', async () => {
  const { options, sent, release } = await authHooks()
  const pending = options.emailAndPassword!.onExistingUserSignUp!({ user: { email: 'ana@example.com' } as never })
  assert.equal(await settled(pending), false)
  release()
  await pending
  assert.equal(sent.length, 1)
})

test('existing account notice links to sign-in and escapes it in HTML', async () => {
  const { existingAccountEmail } = await import('../src/auth.ts')
  const mail = existingAccountEmail('ana@example.com', 'http://a"<b>')
  assert.equal(mail.to, 'ana@example.com')
  assert.match(mail.text, /http:\/\/a"<b>\/login/)
  assert.match(mail.html, /href="http:\/\/a&quot;&lt;b&gt;\/login"/)
})

test('SMTP: only a cut or timeout after the message was handed over is uncertain', () => {
  assert.equal(smtpMayHaveDelivered({ code: 'ETIMEDOUT', command: 'CONN' }, false), false)
  assert.equal(smtpMayHaveDelivered({ code: 'EMESSAGE', command: 'DATA', responseCode: 554 }, true), false)
  assert.equal(smtpMayHaveDelivered({ code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'CONN' }, true), true)
  assert.equal(smtpMayHaveDelivered({ code: 'ECONNECTION', command: 'CONN' }, true), true)
})

/** A scripted SMTP server: greets, accepts the envelope, then does `atData` once DATA comes (or `atEhlo` before). */
async function fakeSmtp(script: { atEhlo?: 'close'; atData: 'close-after-body' | 'refuse'; pipeliningCutAtMail?: boolean; pipelining?: boolean; dataReply?: string }) {
  const { createServer } = await import('node:net')
  const server = createServer((socket) => {
    let inBody = false
    socket.write('220 fake ESMTP\r\n')
    socket.on('data', (chunk) => {
      const text = chunk.toString()
      if (inBody) {
        if (text.includes('\r\n.\r\n')) socket.destroy() // the message arrived; the answer never comes
        return
      }
      for (const line of text.split('\r\n').filter(Boolean)) {
        if (/^(EHLO|HELO)/i.test(line)) {
          if (script.atEhlo === 'close') return void socket.destroy()
          socket.write(script.pipeliningCutAtMail || script.pipelining ? '250-fake\r\n250 PIPELINING\r\n' : '250 fake\r\n')
        } else if (/^MAIL/i.test(line) && script.pipeliningCutAtMail) return void socket.destroy() // MAIL, RCPT and DATA came together
        else if (/^(MAIL|RCPT)/i.test(line)) socket.write('250 ok\r\n')
        else if (/^DATA/i.test(line)) {
          if (script.atData === 'refuse') socket.write('554 no\r\n')
          else {
            inBody = true
            socket.write(`${script.dataReply ?? '354 go'}\r\n`)
          }
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, close: () => new Promise((r) => server.close(r)) }
}

test('SMTP against a real socket: a cut after the message is uncertain; a cut before it or a refusal is not', { timeout: 10_000 }, async () => {
  const send = (port: number) => smtpSender({ host: '127.0.0.1', port, from: 'a@b.co', timeoutMs: 2_000 })(message)
  const afterBody = await fakeSmtp({ atData: 'close-after-body' })
  await assert.rejects(send(afterBody.port), DeliveryUncertainError)
  await afterBody.close()
  const beforeMessage = await fakeSmtp({ atEhlo: 'close', atData: 'refuse' })
  await assert.rejects(send(beforeMessage.port), (e) => !(e instanceof DeliveryUncertainError))
  await beforeMessage.close()
  // Some servers answer DATA with 250, and nodemailer sends the body all the same.
  const answers250 = await fakeSmtp({ atData: 'close-after-body', dataReply: '250 send it' })
  await assert.rejects(send(answers250.port), DeliveryUncertainError)
  await answers250.close()
  // With PIPELINING each answer still goes to its command: the 354 is DATA's, after the envelope's.
  const pipelinedBody = await fakeSmtp({ atData: 'close-after-body', pipelining: true })
  await assert.rejects(send(pipelinedBody.port), DeliveryUncertainError)
  await pipelinedBody.close()
  const pipelined = await fakeSmtp({ atData: 'close-after-body', pipeliningCutAtMail: true })
  await assert.rejects(send(pipelined.port), (e) => !(e instanceof DeliveryUncertainError))
  await pipelined.close()
  const refused = await fakeSmtp({ atData: 'refuse' })
  await assert.rejects(send(refused.port), (e) => !(e instanceof DeliveryUncertainError) && /554/.test((e as Error).message))
  await refused.close()
})

test('SMTP: a deadline cuts the whole send off, even while the server keeps the connection busy', { timeout: 5_000 }, async () => {
  const { createServer } = await import('node:net')
  const timers: NodeJS.Timeout[] = []
  const drip = createServer((socket) => {
    // A greeting that never ends: each line resets the idle timer, the greeting timer is far away.
    timers.push(setInterval(() => socket.write('220-still greeting\r\n'), 50))
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => drip.listen(0, '127.0.0.1', resolve))
  try {
    const port = (drip.address() as { port: number }).port
    const started = Date.now()
    await assert.rejects(smtpSender({ host: '127.0.0.1', port, from: 'a@b.co', timeoutMs: 4_000, deadlineMs: 300 })(message), (e) => !(e instanceof DeliveryUncertainError))
    assert.ok(Date.now() - started < 2_000)
  } finally {
    for (const t of timers) clearInterval(t)
    drip.close()
  }
})
