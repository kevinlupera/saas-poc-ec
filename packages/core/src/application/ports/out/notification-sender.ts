import type { NotificationContent } from './notification-queue.ts'

/** Driven port: one delivery provider (Resend, SMTP, ...). Rejects when the provider did not accept the message. */
export interface NotificationSender {
  /** Stable name stored in the delivery log, e.g. `resend`. */
  provider: string
  send(content: NotificationContent): Promise<void>
}
