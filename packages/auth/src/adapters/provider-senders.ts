import { randomUUID } from 'node:crypto'
import { DeliveryUncertainError, type NotificationSender, type ProviderWithSecrets } from '@saas/core'
import { emailNotificationSender } from './notification-sender.ts'
import { resendSender, smtpSender } from './email.ts'

const TIMEOUT_MS = 30_000
/** A test send's limit: under an API gateway's 30 s integration timeout. */
const TEST_LIMIT_MS = 20_000

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * A whole SMTP send's limit in the queue: well under the worker's 5-minute lease, as staff can point a provider at any
 * server, and one that answers slowly line by line would otherwise never trip nodemailer's idle timeout (D8).
 */
export const QUEUE_SEND_DEADLINE_MS = 90_000

/**
 * An email sender for a global provider (SA-17): Resend or SMTP with its stored settings and credentials. Its name in
 * the delivery log is the kind, the provider's id and its credentials version: stable across renames and reorders, as a
 * message pinned to a provider (an uncertain delivery) must find the same one, and different once its account or
 * server changes, where a retry could send a second copy. SMTP to anything but this machine uses TLS when the server offers it.
 */
export function providerEmailSender(p: ProviderWithSecrets, { timeoutMs, deadlineMs = QUEUE_SEND_DEADLINE_MS }: { timeoutMs?: number; deadlineMs?: number } = {}): NotificationSender {
  const provider = `${p.kind}:${p.id}:${p.credentialsVersion}`
  if (p.kind === 'resend') return emailNotificationSender(provider, resendSender({ apiKey: p.secrets.apiKey!, from: p.settings.from!, timeoutMs }))
  if (p.kind === 'smtp') {
    const auth = p.secrets.user && p.secrets.password ? { user: p.secrets.user, pass: p.secrets.password } : undefined
    const plaintext = !auth && LOCAL_HOSTS.has(p.settings.host!)
    return emailNotificationSender(provider, smtpSender({ host: p.settings.host!, port: Number(p.settings.port), from: p.settings.from!, auth, plaintext, timeoutMs, deadlineMs }), { idempotent: false })
  }
  throw new Error(`Not an email provider: ${p.kind}`)
}

/** WhatsApp Business (Meta Cloud API): one text message. The status only, never the body, which may echo the number. */
async function sendWhatsApp(p: ProviderWithSecrets, to: string, text: string, timeoutMs = TIMEOUT_MS) {
  const response = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(p.settings.phoneNumberId!)}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${p.secrets.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/^\+/, ''), type: 'text', text: { body: text } }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`WhatsApp rejected the message: HTTP ${response.status}`)
}

/** SMS through Twilio: one message. */
async function sendSms(p: ProviderWithSecrets, to: string, text: string, timeoutMs = TIMEOUT_MS) {
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(p.settings.accountSid!)}/Messages.json`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${p.settings.accountSid}:${p.secrets.authToken}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: p.settings.from!, Body: text }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`Twilio rejected the message: HTTP ${response.status}`)
}

const TEST_TEXT = 'Prueba de CitasSaaS: si recibes este mensaje, el proveedor está bien configurado.'

/**
 * Driven adapter for the core `ProviderTester` port (SA-17): one real message through the provider. A failure comes
 * back as its kind and status, never with a credential or the provider's answer.
 */
export const providerTester = {
  async test(p: ProviderWithSecrets, to: string, { limitMs = TEST_LIMIT_MS }: { limitMs?: number } = {}): Promise<{ ok: true } | { ok: false; error: string }> {
    // The test runs inside the API request: every send is cut off at `limitMs`, under an API gateway's 30 s limit,
    // so it has ended before the response goes out (Lambda freezes the process after it).
    try {
      if (p.channel === 'email') {
        // Each test its own key: a second test is meant to send again.
        const sender = providerEmailSender(p, { timeoutMs: limitMs, deadlineMs: limitMs })
        await sender.send({ to, subject: 'Prueba de CitasSaaS', text: TEST_TEXT, html: `<p>${TEST_TEXT}</p>` }, { idempotencyKey: `provider-test/${p.id}/${randomUUID()}` })
      } else if (p.kind === 'meta_cloud') await sendWhatsApp(p, to, TEST_TEXT, limitMs)
      else if (p.kind === 'twilio') await sendSms(p, to, TEST_TEXT, limitMs)
      else return { ok: false, error: 'This provider has no test send yet' }
      return { ok: true }
    } catch (error) {
      // SMTP goes to any host staff type: its errors say only whether a mail server answered, and with which code,
      // never the socket error. How long the answer takes can still tell an open port from a closed one, so the test
      // stays a superadmin's, behind a second factor.
      if (p.kind === 'smtp') {
        if (error instanceof DeliveryUncertainError) return { ok: false, error: 'The SMTP server took the message but did not confirm it: check whether it arrived' }
        const code = (error as { responseCode?: unknown })?.responseCode
        return { ok: false, error: typeof code === 'number' ? `The SMTP server refused it: code ${code}` : 'The SMTP server could not be reached or did not answer as a mail server' }
      }
      const message = error instanceof Error ? error.message : 'unknown error'
      return { ok: false, error: message.split('\n')[0]!.slice(0, 200) }
    }
  },
}
