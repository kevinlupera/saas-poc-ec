import { sql } from 'drizzle-orm'
import { boolean, check, foreignKey, integer, jsonb, pgTable, smallint, text, time, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { user } from './auth-schema.ts'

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

/**
 * A professional who takes appointments at one location. `user_id` links the member who may book their own agenda.
 * Archived when that member leaves the agenda (NA-13): not bookable and out of the plan's count, kept for its appointments.
 */
export const professional = pgTable(
  'professional',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('professional_tenant_id_id_unique').on(t.tenantId, t.id),
    foreignKey({ name: 'professional_location_fk', columns: [t.tenantId, t.locationId], foreignColumns: [location.tenantId, location.id] }),
    check('professional_name_check', sql`length(btrim(${t.name})) > 0`),
  ],
)

/** Weekly working hours of a professional (same shape as `schedule_rule`): local wall time of the location. */
export const professionalHours = pgTable(
  'professional_hours',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    professionalId: uuid('professional_id').notNull(),
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'professional_hours_professional_fk',
      columns: [t.tenantId, t.professionalId],
      foreignColumns: [professional.tenantId, professional.id],
    }).onDelete('cascade'),
    check('professional_hours_weekday_range', sql`${t.weekday} between 0 and 6`),
    check('professional_hours_start_before_end', sql`${t.startTime} < ${t.endTime}`),
  ],
)

/**
 * A bookable service (NA-06). Buffers occupy agenda time before and after the appointment but are not shown to clients.
 * Never deleted by the business, only archived: appointments refer to it. The checks repeat `validateService` in core.
 */
export const service = pgTable(
  'service',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    durationMin: integer('duration_min').notNull(),
    bufferBeforeMin: integer('buffer_before_min').notNull().default(0),
    bufferAfterMin: integer('buffer_after_min').notNull().default(0),
    description: text('description'),
    category: text('category'),
    /** `fixed`, `from` (a starting price) or `free`; null = not set. Only the first two have an amount. */
    priceKind: text('price_kind').$type<'fixed' | 'from' | 'free'>(),
    priceCents: integer('price_cents'),
    /** Bookable by the business only, never offered to clients. */
    hidden: boolean('hidden').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** A template sample nobody touched: any UPDATE clears it (trigger `service_touched`), and a type change removes it. */
    fromTemplate: boolean('from_template').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('service_tenant_id_id_unique').on(t.tenantId, t.id),
    check('service_name_check', sql`length(btrim(${t.name})) between 1 and 100`),
    check('service_duration_check', sql`${t.durationMin} between 5 and 1440`),
    check('service_buffers_check', sql`${t.bufferBeforeMin} between 0 and 240 and ${t.bufferAfterMin} between 0 and 240`),
    check('service_text_check', sql`length(${t.description}) <= 1000 and length(${t.category}) <= 50`),
    // `is true`: a null kind must not make the check null, which Postgres accepts.
    check(
      'service_price_check',
      sql`case when ${t.priceKind} is null or ${t.priceKind} = 'free' then ${t.priceCents} is null else (${t.priceKind} in ('fixed', 'from') and ${t.priceCents} >= 0) is true end`,
    ),
  ],
)

/**
 * A business's own configuration (NA-01): copied from its template's version when it is created or changes type, then
 * the business's (a new template version never changes it). Shapes are `TemplateContent`'s in @saas/core, checked there.
 */
export const businessProfile = pgTable(
  'business_profile',
  {
    tenantId: text('tenant_id').primaryKey(),
    terminology: jsonb('terminology').notNull(),
    fields: jsonb('fields').notNull(),
    policies: jsonb('policies').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('business_profile_shape_check', sql`jsonb_typeof(${t.terminology}) = 'object' and jsonb_typeof(${t.fields}) = 'array' and jsonb_typeof(${t.policies}) = 'object'`),
  ],
)
