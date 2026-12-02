import type { NotificationContent } from './notification-queue.ts'

export interface SendOptions {
  /** The same on every attempt of a message, so a provider that supports it (Resend) drops a repeat. */
  idempotencyKey: string
}

/** Driven port: one delivery provider (Resend, SMTP, ...). Rejects when the provider did not accept the message. */
export interface NotificationSender {
  /** Stable name stored in the delivery log, e.g. `resend`. */
  provider: string
  send(content: NotificationContent, options: SendOptions): Promise<void>
}

/**
 * The provider may have accepted the message after all (a timeout, or a request with the same key still in
 * flight). The worker retries the same provider later instead of falling back: a fallback could send it twice.
 */
export class DeliveryUncertainError extends Error {
  override readonly name = 'DeliveryUncertainError'
}
