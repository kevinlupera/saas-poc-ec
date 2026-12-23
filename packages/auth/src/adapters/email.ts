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

/** Commands sent before the message itself: a failure on one of them means nothing was delivered. */
const BEFORE_DATA = new Set(['EHLO', 'HELO', 'LHLO', 'STARTTLS', 'MAIL FROM', 'RCPT TO'])
/** nodemailer's timeouts while connecting or waiting for the greeting, before any command. */
const SETUP_TIMEOUTS = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT'])
/** Network errors from opening the connection: it never existed. */
const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

/**
 * Whether an SMTP failure may still have delivered the email. A refusal from the server (a 4xx/5xx code), a failure to
 * connect or to sign in, a rejected envelope and a failure on a command before the message did not. Anything else may
 * have, as nodemailer reports a timeout or a dropped connection with the command "CONN" whatever stage it was in: it
 * counts as uncertain, so the worker never hands the message to another provider (SMTP has no idempotency key).
 */
export function smtpMayHaveDelivered(error: unknown): boolean {
  const e = error as { responseCode?: unknown; command?: unknown; code?: unknown; originalCode?: unknown; timeoutType?: unknown }
  if (typeof e?.responseCode === 'number' && e.responseCode >= 400) return false
  if (typeof e?.command === 'string' && (BEFORE_DATA.has(e.command) || e.command.startsWith('AUTH '))) return false
  if (e?.code === 'EAUTH' || e?.code === 'EENVELOPE' || e?.code === 'EDNS' || e?.code === 'ETLS') return false
  if (typeof e?.timeoutType === 'string' && SETUP_TIMEOUTS.has(e.timeoutType)) return false
  if (typeof e?.originalCode === 'string' && NEVER_CONNECTED.has(e.originalCode)) return false
  return true
}
