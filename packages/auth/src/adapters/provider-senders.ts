import { randomUUID } from 'node:crypto'
import type { NotificationSender, ProviderWithSecrets } from '@saas/core'
import { emailNotificationSender } from './notification-sender.ts'
import { resendSender, smtpSender } from './email.ts'

const TIMEOUT_MS = 30_000

/** An email sender for a global provider (SA-17): Resend or SMTP with its stored settings and credentials. */
export function providerEmailSender(p: ProviderWithSecrets): NotificationSender {
  if (p.kind === 'resend') return emailNotificationSender(`resend:${p.name}`, resendSender({ apiKey: p.secrets.apiKey!, from: p.settings.from! }))
  if (p.kind === 'smtp') {
    const auth = p.secrets.user && p.secrets.password ? { user: p.secrets.user, pass: p.secrets.password } : undefined
    return emailNotificationSender(`smtp:${p.name}`, smtpSender({ host: p.settings.host!, port: Number(p.settings.port), from: p.settings.from!, auth }))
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
  async test(p: ProviderWithSecrets, to: string): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      if (p.channel === 'email') {
        // Each test its own key: a second test is meant to send again.
        await providerEmailSender(p).send({ to, subject: 'Prueba de CitasSaaS', text: TEST_TEXT, html: `<p>${TEST_TEXT}</p>` }, { idempotencyKey: `provider-test/${p.id}/${randomUUID()}` })
      } else if (p.kind === 'meta_cloud') await sendWhatsApp(p, to, TEST_TEXT)
      else if (p.kind === 'twilio') await sendSms(p, to, TEST_TEXT)
      else return { ok: false, error: 'This provider has no test send yet' }
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error'
      // nodemailer's messages can quote the server's answer; keep the first line, bounded.
      return { ok: false, error: message.split('\n')[0]!.slice(0, 200) }
    }
  },
}
