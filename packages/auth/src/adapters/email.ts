import { DeliveryUncertainError } from '@saas/core'
import { connect, type Socket } from 'node:net'
import { createTransport } from 'nodemailer'

export interface EmailMessage {
  to: string
  subject: string
  text: string
  html: string
}

export const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export type SendEmail = (message: EmailMessage, options?: { idempotencyKey?: string }) => Promise<void>

/** Errors from opening a connection: the request never went out. */
const NEVER_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])

/** Well under the notification worker's lease (5 min), so a slow request never overlaps a reclaim. */
const RESEND_TIMEOUT_MS = 30_000

/**
 * Production: Resend HTTP API. One request does not justify the SDK.
 * With an idempotency key, Resend drops a repeat of the same message for 24 hours.
 * It may still be delivered after a timeout, a 409 (same key still in flight, or reused), a 5xx or a connection lost
 * once the request went out: DeliveryUncertainError, retried on Resend alone with the same key. Only a failure to
 * connect, or a 4xx, is a clear failure.
 */
export function resendSender({ apiKey, from, timeoutMs = RESEND_TIMEOUT_MS }: { apiKey: string; from: string; timeoutMs?: number }): SendEmail {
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
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') throw new DeliveryUncertainError(`Resend did not answer in ${timeoutMs / 1000}s`)
      const cause = (error as { cause?: { code?: unknown } })?.cause?.code
      // No network cause (a malformed header, say) or a failure to connect: the request never went out.
      if (typeof cause !== 'string' || NEVER_CONNECTED.has(cause) || /^(CERT_|ERR_TLS_|ERR_SSL_)|SELF_SIGNED|UNABLE_TO_/.test(cause)) throw error
      throw new DeliveryUncertainError(`Resend did not answer: the connection was lost (${cause})`)
    }
    // Status only: the body may echo the recipient.
    if (response.status === 409 || response.status >= 500) throw new DeliveryUncertainError(`Resend did not confirm the email: HTTP ${response.status}`)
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
  deadlineMs,
}: {
  host: string
  port: number
  from: string
  auth?: { user: string; pass: string }
  /** No TLS at all (Mailpit). Without it and without credentials, STARTTLS is used when the server offers it. */
  plaintext?: boolean
  timeoutMs?: number
  /** If set, the whole send is cut off after this long (its socket is closed), whatever stage it is in. */
  deadlineMs?: number
}): SendEmail {
  const tls = auth ? { auth, secure: port === 465, requireTLS: port !== 465 } : plaintext ? { secure: false, ignoreTLS: true } : { secure: port === 465 }
  return async (message) => {
    // One connection per message, watched: whether the server took the message (a 2xx or 3xx answer to DATA, usually
    // 354, after which nodemailer sends the body) tells a clear failure from an uncertain one, as nodemailer tags
    // timeouts and cuts with "CONN" at any stage. Answers come in the order of the commands, also with PIPELINING,
    // where DATA leaves with the envelope before any answer: each answer is matched to its command.
    let messageStarted = false
    const awaiting: string[] = []
    const watch = () => {}
    // The connection is ours (opened here, then handed to nodemailer), so a deadline can close it at any stage.
    let socket: Socket | undefined
    const deadline = deadlineMs ? setTimeout(() => socket?.destroy(), deadlineMs) : undefined
    const transport = createTransport({
      host,
      port,
      ...tls,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
      transactionLog: true,
      getSocket: (_options: unknown, callback: (error: Error | null, socketOptions?: { connection: Socket }) => void) => {
        let answered = false
        const answer = (error: Error | null) => {
          if (answered) return
          answered = true
          opening.setTimeout(0)
          callback(error, error ? undefined : { connection: opening })
        }
        const opening = connect({ host, port })
        socket = opening
        opening.setTimeout(timeoutMs, () => opening.destroy(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' })))
        opening.once('connect', () => answer(null))
        opening.once('error', (error) => answer(error))
        opening.once('close', () => answer(new Error('Connection closed before it was open')))
      },
      logger: {
        debug: (entry: { tnx?: string }, line: unknown) => {
          if (entry?.tnx === 'client') awaiting.push(String(line).split(' ')[0]!.toUpperCase())
          else if (entry?.tnx === 'server' && awaiting.shift() === 'DATA' && /^[23]\d\d\b/.test(String(line))) messageStarted = true
        },
        trace: watch,
        info: watch,
        warn: watch,
        error: watch,
        fatal: watch,
        level: watch,
      },
    })
    try {
      await transport.sendMail({ from, ...message })
    } catch (error) {
      if (smtpMayHaveDelivered(error, messageStarted)) throw new DeliveryUncertainError(`SMTP did not confirm the email: ${(error as Error).message.split('\n')[0]}`)
      throw error
    } finally {
      clearTimeout(deadline)
      transport.close()
    }
  }
}

/**
 * Whether an SMTP failure may still have delivered the email: only once the server took the message (2xx/3xx to DATA), and only if the
 * server did not refuse it (a 4xx/5xx code). A dropped connection or a timeout after that is uncertain, so the worker
 * never hands the message to another provider (SMTP has no idempotency key). Anything before it delivered nothing.
 */
export function smtpMayHaveDelivered(error: unknown, messageStarted: boolean): boolean {
  if (!messageStarted) return false
  const code = (error as { responseCode?: unknown })?.responseCode
  return !(typeof code === 'number' && code >= 400)
}
