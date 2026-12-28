import { sql } from 'drizzle-orm'
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'
import { organization } from './auth-schema.ts'

// Platform tables: data of the platform itself, read and written only by platform use cases (staff authorized with
// `authorizePlatformAction`) and by the Postgres limit checks. They have no `tenant_id` and no RLS, like Better
// Auth's `organization` and `member`: a row about a tenant names it with `organization_id`. Never put a tenant's
// business data (agenda, clients, payments) in one; that goes in a business table with `tenant_id` and RLS.
// `pnpm test:db` keeps the list of platform tables (PLATFORM_TABLES) and fails on one with a `tenant_id` column.

/** A plan (SA-07). Its terms live in `plan_version`; `current_version_id` is what new subscribers get. */
export const plan = pgTable(
  'plan',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    // Set right after the first version is inserted (same transaction); null only inside that transaction.
    currentVersionId: uuid('current_version_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The current version must be one of this plan's own versions.
    foreignKey({ name: 'plan_current_version_fk', columns: [t.id, t.currentVersionId], foreignColumns: [planVersion.planId, planVersion.id] }),
    check('plan_code_check', sql`${t.code} ~ '^[a-z0-9][a-z0-9-]{1,39}$'`),
    check('plan_name_check', sql`length(btrim(${t.name})) between 1 and 100`),
  ],
)

/**
 * The terms of one version of a plan. Immutable: a trigger in the migration rejects UPDATE, DELETE and TRUNCATE, so
 * a tenant's terms never change under it. Limits are null for unlimited.
 */
export const planVersion = pgTable(
  'plan_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Annotated: `plan` and `plan_version` reference each other, which TypeScript cannot infer.
    planId: uuid('plan_id')
      .notNull()
      .references((): AnyPgColumn => plan.id),
    version: integer('version').notNull(),
    priceCents: integer('price_cents').notNull(),
    currency: text('currency').notNull(),
    maxProfessionals: integer('max_professionals'),
    maxLocations: integer('max_locations'),
    maxBookingsPerMonth: integer('max_bookings_per_month'),
    whatsappCredits: integer('whatsapp_credits').notNull(),
    smsCredits: integer('sms_credits').notNull(),
    modules: text('modules').array().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('plan_version_plan_version_unique').on(t.planId, t.version),
    // Target of `plan_current_version_fk`.
    unique('plan_version_plan_id_id_unique').on(t.planId, t.id),
    check('plan_version_version_check', sql`${t.version} > 0`),
    check('plan_version_price_check', sql`${t.priceCents} >= 0`),
    check('plan_version_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'plan_version_limits_check',
      sql`coalesce(${t.maxProfessionals}, 0) >= 0 and coalesce(${t.maxLocations}, 0) >= 0 and coalesce(${t.maxBookingsPerMonth}, 0) >= 0`,
    ),
    check('plan_version_credits_check', sql`${t.whatsappCredits} >= 0 and ${t.smsCredits} >= 0`),
    check('plan_version_created_by_check', sql`length(${t.createdBy}) > 0`),
  ],
)

/** The plan version a tenant is on. One row per tenant; no row means no plan yet (no limits apply). */
export const tenantSubscription = pgTable(
  'tenant_subscription',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersion.id),
    /** Mirrors SUBSCRIPTION_STATUSES in @saas/core: trial, active, or past_due (moroso). */
    status: text('status').$type<'trial' | 'active' | 'past_due'>().notNull().default('active'),
    /** When the trial ends (SA-08): set exactly while `status` is `trial`. */
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    /** The plan it had before the trial (a free one, or none): where a trial ending read-only puts it back. */
    preTrialPlanVersionId: uuid('pre_trial_plan_version_id').references(() => planVersion.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('tenant_subscription_plan_version_idx').on(t.planVersionId),
    check('tenant_subscription_status_check', sql`${t.status} in ('trial', 'active', 'past_due')`),
    check('tenant_subscription_trial_check', sql`(${t.status} = 'trial') = (${t.trialEndsAt} is not null)`),
    check('tenant_subscription_pre_trial_check', sql`${t.status} = 'trial' or ${t.preTrialPlanVersionId} is null`),
    index('tenant_subscription_trial_ends_idx').on(t.trialEndsAt),
  ],
)

/**
 * The platform's record of a tenant (SA-01): business type and suspension. No row means defaults (no business type,
 * not suspended). Suspension (SA-03) keeps every business row: only access changes.
 */
export const tenantAccount = pgTable(
  'tenant_account',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** Business type key (e.g. `barberia`), set at sign-up or by staff. */
    vertical: text('vertical'),
    /** The template version the business was created from (SA-13). It keeps it: a newer version never changes it. */
    templateVersionId: uuid('template_version_id').references((): AnyPgColumn => verticalTemplateVersion.id),
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    /** When the business's trial started (SA-08); never cleared: one trial per business. */
    trialStartedAt: timestamp('trial_started_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('tenant_account_vertical_idx').on(t.vertical),
    index('tenant_account_template_version_idx').on(t.templateVersionId),
    check('tenant_account_vertical_check', sql`${t.vertical} ~ '^[a-z0-9][a-z0-9-]{1,39}$'`),
  ],
)

/** History of a tenant's subscription: who moved it to which plan version, when and why. Append-only (trigger). */
export const subscriptionEvent = pgTable(
  'subscription_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id').notNull(),
    kind: text('kind').$type<'assigned' | 'migrated'>().notNull(),
    fromPlanVersionId: uuid('from_plan_version_id'),
    toPlanVersionId: uuid('to_plan_version_id').notNull(),
    actorId: text('actor_id').notNull(),
    reason: text('reason').notNull(),
    // When the change happened, not when its transaction started: concurrent changes to one tenant sort right.
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    // No cascade: the history of a deleted organization is kept, so its row blocks nothing and names a gone tenant.
    foreignKey({ name: 'subscription_event_from_fk', columns: [t.fromPlanVersionId], foreignColumns: [planVersion.id] }),
    foreignKey({ name: 'subscription_event_to_fk', columns: [t.toPlanVersionId], foreignColumns: [planVersion.id] }),
    index('subscription_event_organization_idx').on(t.organizationId, t.at),
    check('subscription_event_kind_check', sql`${t.kind} in ('assigned', 'migrated')`),
    check('subscription_event_actor_check', sql`length(${t.actorId}) > 0`),
    check('subscription_event_reason_check', sql`length(btrim(${t.reason})) between 1 and 500`),
  ],
)

/**
 * Audit of suspensions and reactivations (SA-03): who, when and why. Append-only (trigger). A suspension changes
 * access only: no business row is deleted or changed.
 */
export const tenantStatusEvent = pgTable(
  'tenant_status_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id').notNull(),
    kind: text('kind').$type<'suspended' | 'reactivated'>().notNull(),
    actorId: text('actor_id').notNull(),
    reason: text('reason').notNull(),
    // When the change happened, not when its transaction started.
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    index('tenant_status_event_organization_idx').on(t.organizationId, t.at),
    check('tenant_status_event_kind_check', sql`${t.kind} in ('suspended', 'reactivated')`),
    check('tenant_status_event_actor_check', sql`length(${t.actorId}) > 0`),
    check('tenant_status_event_reason_check', sql`length(btrim(${t.reason})) between 1 and 500`),
  ],
)

/**
 * The module catalog (SA-14). `stage` mirrors MODULE_STAGES in @saas/core: `general` follows each plan's `modules`,
 * `beta` is on only for businesses given access, `disabled` is off for everyone.
 */
export const module = pgTable(
  'module',
  {
    key: text('key').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    stage: text('stage').$type<'general' | 'beta' | 'disabled'>().notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('module_key_check', sql`${t.key} ~ '^[a-z0-9][a-z0-9-]{1,39}$'`),
    check('module_name_check', sql`length(btrim(${t.name})) between 1 and 100`),
    check('module_description_check', sql`length(${t.description}) <= 500`),
    check('module_stage_check', sql`${t.stage} in ('general', 'beta', 'disabled')`),
  ],
)

/** A business's override of one module (SA-14): on (beta access, or outside its plan) or off. No row follows the stage and plan. */
export const tenantModule = pgTable(
  'tenant_module',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    moduleKey: text('module_key')
      .notNull()
      .references(() => module.key),
    enabled: boolean('enabled').notNull(),
    actorId: text('actor_id').notNull(),
    reason: text('reason').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    primaryKey({ name: 'tenant_module_pk', columns: [t.organizationId, t.moduleKey] }),
    index('tenant_module_module_idx').on(t.moduleKey),
    check('tenant_module_actor_check', sql`length(${t.actorId}) > 0`),
    check('tenant_module_reason_check', sql`length(btrim(${t.reason})) between 1 and 500`),
  ],
)

/** History of a business's module overrides: who set or removed (`enabled` null) one, when and why. Append-only (trigger). */
export const tenantModuleEvent = pgTable(
  'tenant_module_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id').notNull(),
    moduleKey: text('module_key')
      .notNull()
      .references(() => module.key),
    enabled: boolean('enabled'),
    actorId: text('actor_id').notNull(),
    reason: text('reason').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    index('tenant_module_event_organization_idx').on(t.organizationId, t.at),
    check('tenant_module_event_actor_check', sql`length(${t.actorId}) > 0`),
    check('tenant_module_event_reason_check', sql`length(btrim(${t.reason})) between 1 and 500`),
  ],
)

/**
 * A vertical template (SA-13): the starting configuration of a type of business. `key` is the business type
 * (`tenant_account.vertical`). Its content lives in `vertical_template_version`.
 */
export const verticalTemplate = pgTable(
  'vertical_template',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    // Set right after the first version is inserted (same transaction); null only inside that transaction.
    currentVersionId: uuid('current_version_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'vertical_template_current_version_fk', columns: [t.id, t.currentVersionId], foreignColumns: [verticalTemplateVersion.templateId, verticalTemplateVersion.id] }),
    check('vertical_template_key_check', sql`${t.key} ~ '^[a-z0-9][a-z0-9-]{1,39}$'`),
    check('vertical_template_name_check', sql`length(btrim(${t.name})) between 1 and 100`),
  ],
)

/** One version of a template's content (`TemplateContent` in @saas/core, checked there). Immutable (trigger). */
export const verticalTemplateVersion = pgTable(
  'vertical_template_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    templateId: uuid('template_id')
      .notNull()
      .references((): AnyPgColumn => verticalTemplate.id),
    version: integer('version').notNull(),
    content: jsonb('content').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('vertical_template_version_template_version_unique').on(t.templateId, t.version),
    unique('vertical_template_version_template_id_id_unique').on(t.templateId, t.id),
    check('vertical_template_version_version_check', sql`${t.version} > 0`),
    check('vertical_template_version_content_check', sql`jsonb_typeof(${t.content}) = 'object'`),
    check('vertical_template_version_created_by_check', sql`length(${t.createdBy}) > 0`),
  ],
)

/**
 * The platform's default messages to clients (SA-15): one per kind (`MESSAGE_KINDS` in @saas/core) and language.
 * A business that has not worded a message itself, or through its template, sends this one.
 */
export const defaultMessage = pgTable(
  'default_message',
  {
    kind: text('kind').$type<'confirmation' | 'reminder' | 'cancellation' | 'rescheduled'>().notNull(),
    locale: text('locale').$type<'es' | 'en'>().notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    updatedBy: text('updated_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    primaryKey({ name: 'default_message_pk', columns: [t.kind, t.locale] }),
    check('default_message_kind_check', sql`${t.kind} in ('confirmation', 'reminder', 'cancellation', 'rescheduled')`),
    check('default_message_locale_check', sql`${t.locale} in ('es', 'en')`),
    check('default_message_subject_check', sql`length(btrim(${t.subject})) between 1 and 150`),
    check('default_message_body_check', sql`length(btrim(${t.body})) between 1 and 1000`),
  ],
)

/** Every text a default message has had: who changed it, when, and to what. Append-only (trigger). */
export const defaultMessageEvent = pgTable(
  'default_message_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    locale: text('locale').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    actorId: text('actor_id').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    foreignKey({ name: 'default_message_event_message_fk', columns: [t.kind, t.locale], foreignColumns: [defaultMessage.kind, defaultMessage.locale] }),
    index('default_message_event_message_idx').on(t.kind, t.locale, t.at),
    check('default_message_event_actor_check', sql`length(${t.actorId}) > 0`),
  ],
)

/**
 * The trial policy (SA-08): one row. How long a trial lasts and what happens when it ends without a paid plan: stay
 * active (`free`) or become read-only (`block`, a suspension as SA-03). Either way a business with no plan of its own
 * lands on the free plan (`free_plan_id`, price 0), never on no plan (no plan means no limits).
 */
export const trialPolicy = pgTable(
  'trial_policy',
  {
    id: boolean('id').primaryKey().default(true),
    days: integer('days').notNull(),
    onExpiry: text('on_expiry').$type<'free' | 'block'>().notNull(),
    freePlanId: uuid('free_plan_id')
      .notNull()
      .references(() => plan.id),
    updatedBy: text('updated_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('trial_policy_single_row_check', sql`${t.id}`),
    check('trial_policy_days_check', sql`${t.days} between 1 and 90`),
    check('trial_policy_on_expiry_check', sql`${t.onExpiry} in ('free', 'block')`),
  ],
)

/**
 * Global providers (SA-17): the platform's email, WhatsApp, SMS and storage accounts. `settings` holds what is not
 * secret (addresses, hosts); `secrets` holds the credentials as sealed by the API (AES-256-GCM, `SecretBox`), never
 * in clear, with `secret_hints` (last characters) for staff. Per channel, `priority` orders them: the first enabled
 * is used, the next ones only when it fails clearly.
 */
export const platformProvider = pgTable(
  'platform_provider',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channel: text('channel').$type<'email' | 'whatsapp' | 'sms' | 'storage'>().notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    settings: jsonb('settings').$type<Record<string, string>>().notNull(),
    secrets: text('secrets').notNull(),
    secretHints: jsonb('secret_hints').$type<Record<string, string>>().notNull(),
    priority: integer('priority').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedBy: text('updated_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('platform_provider_channel_idx').on(t.channel, t.priority),
    check('platform_provider_channel_check', sql`${t.channel} in ('email', 'whatsapp', 'sms', 'storage')`),
    check('platform_provider_priority_check', sql`${t.priority} between 1 and 10`),
    check('platform_provider_settings_check', sql`jsonb_typeof(${t.settings}) = 'object'`),
    // A sealed value (`v1.<iv>.<tag>.<data>`), never a secret in clear.
    check('platform_provider_secrets_sealed_check', sql`${t.secrets} ~ '^v1\\.'`),
  ],
)

/** Every change to a provider (SA-17), append-only: who, when and what, in words, never a secret. */
export const platformProviderEvent = pgTable(
  'platform_provider_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    providerId: uuid('provider_id')
      .notNull()
      .references(() => platformProvider.id),
    summary: text('summary').notNull(),
    actorId: text('actor_id').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index('platform_provider_event_provider_idx').on(t.providerId, t.at), check('platform_provider_event_actor_check', sql`length(${t.actorId}) > 0`)],
)

/**
 * What a business paid the platform (SA-18), recorded by hand by staff until recurring billing exists (SA-09). Not
 * the payments a business takes from its own clients: those are its business data. A trigger rejects DELETE, TRUNCATE
 * and every UPDATE but voiding once, so a mistake is voided and recorded again, never rewritten.
 */
export const subscriptionPayment = pgTable(
  'subscription_payment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // No foreign key: the payments of a deleted organization are kept, like its `subscription_event` rows.
    organizationId: text('organization_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    /** Mirrors PAYMENT_METHODS in @saas/core. */
    method: text('method').$type<'transfer' | 'cash' | 'card'>().notNull(),
    /** Calendar date it was paid. */
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    /** Normalized by `normalizeReference` in @saas/core (upper case, no spaces or dashes), so the unique index sees one spelling. */
    reference: text('reference'),
    payerName: text('payer_name'),
    note: text('note'),
    recordedBy: text('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: text('voided_by'),
    voidReason: text('void_reason'),
  },
  (t) => [
    index('subscription_payment_organization_idx').on(t.organizationId, t.paidOn),
    // The same transfer recorded twice (a double click, two staff members) is refused; a voided one can be recorded again.
    uniqueIndex('subscription_payment_reference_unique').on(t.organizationId, t.method, t.reference).where(sql`${t.voidedAt} is null`),
    check('subscription_payment_amount_check', sql`${t.amountCents} > 0`),
    check('subscription_payment_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('subscription_payment_method_check', sql`${t.method} in ('transfer', 'cash', 'card')`),
    check('subscription_payment_reference_check', sql`(${t.reference} is not null or ${t.method} = 'cash') and (${t.reference} is null or length(btrim(${t.reference})) between 1 and 100)`),
    // The duplicate check compares references as stored: one typed another way (`trx 0098-7654`) must not slip past it.
    check('subscription_payment_reference_normalized_check', sql`${t.reference} !~ '[a-z[:space:]-]'`),
    check('subscription_payment_recorded_by_check', sql`length(${t.recordedBy}) > 0`),
    check(
      'subscription_payment_void_check',
      sql`num_nonnulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) = 0 or (num_nonnulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) = 3 and length(btrim(${t.voidReason})) between 1 and 500)`,
    ),
  ],
)
