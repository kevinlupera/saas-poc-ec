import { DeliveryUncertainError } from '@saas/core'
import { createTransport } from 'nodemailer'

export interface EmailMessage {
  to: string
  subject: string
  text: string
  html: string
}

export type SendEmail = (message: EmailMessage, options?: { idempotencyKey?: string }) => Promise<void>

/** Well under the notification worker's lease (5 min), so a slow request never overlaps a reclaim. */
const RESEND_TIMEOUT_MS = 30_000

/**
 * Production: Resend HTTP API. One request does not justify the SDK.
 * With an idempotency key, Resend drops a repeat of the same message for 24 hours.
 * A timeout or a 409 (same key still in flight, or reused) means it may still be delivered: DeliveryUncertainError.
 */
export function resendSender({ apiKey, from }: { apiKey: string; from: string }): SendEmail {
  return async (message, { idempotencyKey } = {}) => {
    let response: Response
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        body: JSON.stringify({ from, ...message }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') throw new DeliveryUncertainError(`Resend did not answer in ${RESEND_TIMEOUT_MS / 1000}s`)
      throw error
    }
    // Status only: the body may echo the recipient.
    if (response.status === 409) throw new DeliveryUncertainError('Resend rejected the email: HTTP 409')
    if (!response.ok) throw new Error(`Resend rejected the email: HTTP ${response.status}`)
  }
}

/**
 * SMTP. Without credentials: plain SMTP to Mailpit (local development and tests), no TLS or auth. With credentials (a
 * global provider, SA-17): TLS is required, implicit on port 465 and STARTTLS otherwise, so a password never travels
 * in clear.
 * nodemailer waits up to 2 min to connect and 10 min on an idle socket by default, longer than the
 * notification worker's lease: `timeoutMs` bounds the connection, the greeting and each idle wait.
 */
export function smtpSender({
  host,
  port,
  from,
  auth,
  plaintext = !auth,
  timeoutMs = 30_000,
}: {
  host: string
  port: number
  from: string
  auth?: { user: string; pass: string }
  /** No TLS at all (Mailpit). Without it and without credentials, STARTTLS is used when the server offers it. */
  plaintext?: boolean
  timeoutMs?: number
}): SendEmail {
  const tls = auth ? { auth, secure: port === 465, requireTLS: port !== 465 } : plaintext ? { secure: false, ignoreTLS: true } : { secure: port === 465 }
  const transport = createTransport({
    host,
    port,
    ...tls,
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  })
  return async (message) => {
    try {
      await transport.sendMail({ from, ...message })
    } catch (error) {
      if (smtpMayHaveDelivered(error)) throw new DeliveryUncertainError(`SMTP did not confirm the email: ${(error as Error).message.split('\n')[0]}`)
      throw error
    }
  }
}

/** Commands sent before the message itself: a failure there means nothing was delivered. */
const BEFORE_DATA = new Set(['CONN', 'EHLO', 'HELO', 'LHLO', 'STARTTLS', 'AUTH PLAIN', 'AUTH LOGIN', 'AUTH XOAUTH2', 'AUTH CRAM-MD5', 'MAIL FROM', 'RCPT TO'])

/**
 * Whether an SMTP failure may still have delivered the email. A refusal from the server (a 4xx/5xx code) or a failure
 * before the message was sent did not; a dropped connection or timeout while sending it, or after, may have. Those are
 * uncertain, so the worker never hands the message to another provider (SMTP has no idempotency key).
 */
export function smtpMayHaveDelivered(error: unknown): boolean {
  const e = error as { responseCode?: unknown; command?: unknown; code?: unknown }
  if (typeof e?.responseCode === 'number' && e.responseCode >= 400) return false
  if (typeof e?.command === 'string' && BEFORE_DATA.has(e.command)) return false
  if (e?.code === 'EAUTH' || e?.code === 'EENVELOPE' || e?.code === 'EDNS' || e?.code === 'ETLS') return false
  return true
}
