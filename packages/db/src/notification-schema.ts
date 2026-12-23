import { sql } from 'drizzle-orm'
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

const at = (name: string) => timestamp(name, { withTimezone: true })

/** Outgoing message queue (business table: tenant_id + forced RLS in its migration). */
export const notification = pgTable(
  'notification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    channel: text('channel').notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject').notNull(),
    bodyText: text('body_text').notNull(),
    bodyHtml: text('body_html').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: at('next_attempt_at').notNull().defaultNow(),
    lockedUntil: at('locked_until'),
    /**
     * The provider whose delivery was uncertain (it may have sent the message): every later attempt goes to it alone,
     * with the same idempotency key, never to another provider (SA-17).
     */
    pinnedProvider: text('pinned_provider'),
    /** The provider an attempt is sending through right now; a claim that finds it set (the worker died) pins to it. */
    sendingProvider: text('sending_provider'),
    sentAt: at('sent_at'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('notification_tenant_idempotency_key').on(t.tenantId, t.idempotencyKey),
    // Target of the delivery log's composite foreign key.
    unique('notification_tenant_id_key').on(t.tenantId, t.id),
    index('notification_due_idx').on(t.tenantId, t.status, t.nextAttemptAt),
    check('notification_status_check', sql`${t.status} in ('pending', 'processing', 'sent', 'failed')`),
  ],
)

/** Delivery log: one row per provider try of each attempt. Rows are only ever inserted. */
export const notificationDelivery = pgTable(
  'notification_delivery',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    notificationId: uuid('notification_id').notNull(),
    attempt: integer('attempt').notNull(),
    provider: text('provider').notNull(),
    outcome: text('outcome').notNull(),
    error: text('error'),
    attemptedAt: at('attempted_at').notNull(),
  },
  (t) => [
    // Composite: foreign key checks bypass RLS, so a plain one on notification_id would let a tenant
    // log deliveries against another tenant's message.
    foreignKey({
      name: 'notification_delivery_notification_fk',
      columns: [t.tenantId, t.notificationId],
      foreignColumns: [notification.tenantId, notification.id],
    }).onDelete('cascade'),
    index('notification_delivery_notification_idx').on(t.notificationId),
    check('notification_delivery_outcome_check', sql`${t.outcome} in ('sent', 'failed')`),
  ],
)
