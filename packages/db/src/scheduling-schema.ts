import { sql } from 'drizzle-orm'
import { check, foreignKey, pgTable, smallint, text, time, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

// Business tables (tenant-isolated with `tenantRlsSql` in their migration). Instants are `timestamptz`
// (UTC in storage, independent of the session TimeZone). Schedule rules are local wall time of the
// location (`time` without zone) and are converted with `location.time_zone` when needed
// (`localToUtc` / `utcToLocal` in @saas/core).

/** A location (sede) of a tenant. `time_zone` is an IANA name, validated with `isValidTimeZone` from core. */
export const location = pgTable(
  'location',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    timeZone: text('time_zone').notNull().default('America/Guayaquil'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // Target of the tenant-scoped foreign key below.
  (t) => [unique('location_tenant_id_id_unique').on(t.tenantId, t.id)],
)

/** Weekly opening hours of a location: `weekday` 0 = Sunday ... 6 = Saturday, local start < end. */
export const scheduleRule = pgTable(
  'schedule_rule',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Includes tenant_id: foreign key checks ignore RLS, so a plain location_id could point at another tenant.
    foreignKey({ name: 'schedule_rule_location_fk', columns: [t.tenantId, t.locationId], foreignColumns: [location.tenantId, location.id] }).onDelete(
      'cascade',
    ),
    check('schedule_rule_weekday_range', sql`${t.weekday} between 0 and 6`),
    check('schedule_rule_start_before_end', sql`${t.startTime} < ${t.endTime}`),
  ],
)
