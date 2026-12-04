import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

/**
 * Mirrors `APPOINTMENT_STATUSES` in @saas/core (db does not depend on core). Transition rules live in
 * core; the database only rejects unknown values.
 */
export type AppointmentStatusValue = 'held' | 'pending' | 'confirmed' | 'arrived' | 'in_progress' | 'completed' | 'cancelled' | 'no_show'
const STATUS_SQL = sql.raw(`('held', 'pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show')`)

// Business tables: tenant_id + forced RLS (tenantRlsSql in the migration). Touch them only through withTenant.
export const appointment = pgTable(
  'appointment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    status: text('status').$type<AppointmentStatusValue>().notNull().default('held'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Target of the history's composite foreign key: history can only reference its own tenant's appointments.
    unique('appointment_tenant_id_id_unique').on(t.tenantId, t.id),
    check('appointment_status_check', sql`${t.status} in ${STATUS_SQL}`),
    check('appointment_time_range_check', sql`${t.endsAt} > ${t.startsAt}`),
  ],
)

/**
 * Audit log of appointment status changes: who, when and why. Append-only, enforced by a trigger in the
 * migration (UPDATE, DELETE and TRUNCATE raise). Its foreign key also blocks deleting an appointment
 * that has history.
 */
export const appointmentStatusChange = pgTable(
  'appointment_status_change',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    appointmentId: uuid('appointment_id').notNull(),
    fromStatus: text('from_status').$type<AppointmentStatusValue>().notNull(),
    toStatus: text('to_status').$type<AppointmentStatusValue>().notNull(),
    actorId: text('actor_id').notNull(),
    reason: text('reason').notNull(),
    changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'appointment_status_change_appointment_fk',
      columns: [t.tenantId, t.appointmentId],
      foreignColumns: [appointment.tenantId, appointment.id],
    }),
    index('appointment_status_change_appointment_idx').on(t.tenantId, t.appointmentId, t.changedAt),
    check('appointment_status_change_from_check', sql`${t.fromStatus} in ${STATUS_SQL}`),
    check('appointment_status_change_to_check', sql`${t.toStatus} in ${STATUS_SQL}`),
    check('appointment_status_change_actor_check', sql`length(${t.actorId}) > 0`),
    check('appointment_status_change_reason_check', sql`length(btrim(${t.reason})) > 0`),
  ],
)
