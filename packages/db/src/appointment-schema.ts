import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { location, professional, service } from './scheduling-schema.ts'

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
    locationId: uuid('location_id').notNull(),
    professionalId: uuid('professional_id').notNull(),
    serviceId: uuid('service_id').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    // The appointment plus the service buffers at booking time. Stored, not computed: `timestamptz ± interval` is
    // STABLE, so Postgres rejects it in the exclusion constraint `appointment_no_overlap` (migration 0005).
    occupiedFrom: timestamp('occupied_from', { withTimezone: true }).notNull(),
    occupiedTo: timestamp('occupied_to', { withTimezone: true }).notNull(),
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Target of the history's composite foreign key: history can only reference its own tenant's appointments.
    unique('appointment_tenant_id_id_unique').on(t.tenantId, t.id),
    // Tenant-scoped: foreign key checks ignore RLS.
    foreignKey({ name: 'appointment_location_fk', columns: [t.tenantId, t.locationId], foreignColumns: [location.tenantId, location.id] }),
    foreignKey({ name: 'appointment_professional_fk', columns: [t.tenantId, t.professionalId], foreignColumns: [professional.tenantId, professional.id] }),
    foreignKey({ name: 'appointment_service_fk', columns: [t.tenantId, t.serviceId], foreignColumns: [service.tenantId, service.id] }),
    check('appointment_status_check', sql`${t.status} in ${STATUS_SQL}`),
    check('appointment_time_range_check', sql`${t.endsAt} > ${t.startsAt}`),
    check('appointment_occupied_check', sql`${t.occupiedFrom} <= ${t.startsAt} and ${t.endsAt} <= ${t.occupiedTo}`),
    // A hold always expires, so it can never block the agenda forever.
    check('appointment_hold_expiry_check', sql`${t.status} <> 'held' or ${t.holdExpiresAt} is not null`),
    check('appointment_created_by_check', sql`length(${t.createdBy}) > 0`),
    // The monthly plan limit counts a tenant's appointments created since the start of the month (SA-07).
    index('appointment_tenant_created_idx').on(t.tenantId, t.createdAt),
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
