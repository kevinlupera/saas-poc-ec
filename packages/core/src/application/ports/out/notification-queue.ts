export type NotificationChannel = 'email'
export type NotificationStatus = 'pending' | 'processing' | 'sent' | 'failed'

export interface NotificationContent {
  to: string
  subject: string
  text: string
  html: string
}

export interface NewNotification extends NotificationContent {
  /** Unique per tenant: enqueueing the same key again returns the existing message (never two equal reminders). */
  idempotencyKey: string
  channel: NotificationChannel
  /** Earliest send time; defaults to now. */
  notBefore?: Date
}

export interface Notification extends NotificationContent {
  id: string
  tenantId: string
  idempotencyKey: string
  channel: NotificationChannel
  status: NotificationStatus
  /** Attempts started so far; a claim starts the next one. */
  attempts: number
  nextAttemptAt: Date
  /**
   * Set once a provider's delivery was uncertain, or when an attempt ended while sending through it (its worker died
   * before recording the result): later attempts go to that provider alone.
   */
  pinnedProvider: string | null
}

/** One provider's try within an attempt. Every one is kept in the delivery log. */
export interface DeliveryAttempt {
  provider: string
  outcome: 'sent' | 'failed'
  error?: string
  at: Date
}

/** `pinProvider`: the provider whose delivery was uncertain, kept for every later attempt of the message. */
export type AttemptResult = { status: 'sent' } | { status: 'pending'; nextAttemptAt: Date; pinProvider?: string } | { status: 'failed' }

/** Driven port: a durable, tenant-isolated message queue. */
export interface NotificationQueue {
  enqueue(tenantId: string, notification: NewNotification): Promise<{ notification: Notification; created: boolean }>
  /**
   * Claims up to `limit` due messages for this worker and starts their next attempt. A claimed message is
   * leased for `leaseMs`: no other worker can claim it until then. A message whose lease expired (its
   * worker died) is due again, unless it already used `maxAttempts`: then it becomes `failed`.
   */
  claimDue(tenantId: string, options: { now: Date; limit: number; leaseMs: number; maxAttempts: number }): Promise<Notification[]>
  /**
   * Extends the lease of attempt `attempt` to `now + leaseMs`. Returns false when that attempt no longer
   * holds the message (another run reclaimed it after the lease expired): the caller must not send it.
   * `sendingThrough` notes the provider about to be tried: if the attempt never records its result, the next claim
   * pins the message to that provider, as it may have sent it. `null` clears it (that provider refused clearly).
   */
  renewLease(tenantId: string, id: string, attempt: number, options: { now: Date; leaseMs: number; sendingThrough?: string | null }): Promise<boolean>
  /**
   * Logs every delivery of attempt `attempt` and moves the message to `result`. The state change is
   * ignored when the message was reclaimed meanwhile (its lease expired), so a late worker never
   * overwrites a newer attempt; its deliveries are still logged.
   */
  recordAttempt(tenantId: string, id: string, attempt: number, deliveries: DeliveryAttempt[], result: AttemptResult): Promise<void>
}
