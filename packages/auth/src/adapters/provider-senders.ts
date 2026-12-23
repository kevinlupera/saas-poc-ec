import { randomUUID } from 'node:crypto'
import { DeliveryUncertainError, type NotificationSender, type ProviderWithSecrets } from '@saas/core'
import { emailNotificationSender } from './notification-sender.ts'
import { resendSender, smtpSender } from './email.ts'

const TIMEOUT_MS = 30_000
/** A test send's limit: under an API gateway's 30 s integration timeout. */
const TEST_LIMIT_MS = 20_000

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * An email sender for a global provider (SA-17): Resend or SMTP with its stored settings and credentials. Its name in
 * the delivery log is the kind, the provider's id and its credentials version: stable across renames and reorders, as a
 * message pinned to a provider (an uncertain delivery) must find the same one, and different once its account or
 * server changes, where a retry could send a second copy. SMTP to anything but this machine uses TLS when the server offers it.
 */
export function providerEmailSender(p: ProviderWithSecrets, { timeoutMs }: { timeoutMs?: number } = {}): NotificationSender {
  const provider = `${p.kind}:${p.id}:${p.credentialsVersion}`
  if (p.kind === 'resend') return emailNotificationSender(provider, resendSender({ apiKey: p.secrets.apiKey!, from: p.settings.from!, timeoutMs }))
  if (p.kind === 'smtp') {
    const auth = p.secrets.user && p.secrets.password ? { user: p.secrets.user, pass: p.secrets.password } : undefined
    const plaintext = !auth && LOCAL_HOSTS.has(p.settings.host!)
    return emailNotificationSender(provider, smtpSender({ host: p.settings.host!, port: Number(p.settings.port), from: p.settings.from!, auth, plaintext, timeoutMs }))
  }
  throw new Error(`Not an email provider: ${p.kind}`)
}

/** WhatsApp Business (Meta Cloud API): one text message. The status only, never the body, which may echo the number. */
async function sendWhatsApp(p: ProviderWithSecrets, to: string, text: string) {
  const response = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(p.settings.phoneNumberId!)}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${p.secrets.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/^\+/, ''), type: 'text', text: { body: text } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`WhatsApp rejected the message: HTTP ${response.status}`)
}

/** SMS through Twilio: one message. */
async function sendSms(p: ProviderWithSecrets, to: string, text: string) {
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(p.settings.accountSid!)}/Messages.json`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${p.settings.accountSid}:${p.secrets.authToken}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: p.settings.from!, Body: text }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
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
    const send = async () => {
      if (p.channel === 'email') {
        // Each test its own key: a second test is meant to send again.
        await providerEmailSender(p, { timeoutMs: Math.min(10_000, limitMs) }).send({ to, subject: 'Prueba de CitasSaaS', text: TEST_TEXT, html: `<p>${TEST_TEXT}</p>` }, { idempotencyKey: `provider-test/${p.id}/${randomUUID()}` })
      } else if (p.kind === 'meta_cloud') await sendWhatsApp(p, to, TEST_TEXT)
      else if (p.kind === 'twilio') await sendSms(p, to, TEST_TEXT)
      else return 'not_testable' as const
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // The test runs inside the API request: it answers before an API gateway's 30 s limit, whatever the provider does.
      const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), limitMs)))
      const outcome = await Promise.race([send(), late])
      if (outcome === 'not_testable') return { ok: false, error: 'This provider has no test send yet' }
      if (outcome === 'late') return { ok: false, error: `The provider did not answer in ${Math.max(1, Math.round(limitMs / 1000))} s` }
      return { ok: true }
    } catch (error) {
      // SMTP goes to any host staff type: its errors say only whether a mail server answered, and with which code,
      // never the socket error, which would tell an open port from a closed one on an internal network.
      if (p.kind === 'smtp') {
        if (error instanceof DeliveryUncertainError) return { ok: false, error: 'The SMTP server took the message but did not confirm it: check whether it arrived' }
        const code = (error as { responseCode?: unknown })?.responseCode
        return { ok: false, error: typeof code === 'number' ? `The SMTP server refused it: code ${code}` : 'The SMTP server could not be reached or did not answer as a mail server' }
      }
      const message = error instanceof Error ? error.message : 'unknown error'
      return { ok: false, error: message.split('\n')[0]!.slice(0, 200) }
    } finally {
      clearTimeout(timer)
    }
  },
}
