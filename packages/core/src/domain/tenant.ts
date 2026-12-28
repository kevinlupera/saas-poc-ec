// Tenants as the platform sees them (SA-01 onward): a Better Auth organization plus its platform state.

/** What a tenant's subscription says. `suspended` overrides it while staff keep the tenant suspended (SA-03). */
export const SUBSCRIPTION_STATUSES = ['trial', 'active', 'past_due'] as const
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number]
export const TENANT_STATUSES = [...SUBSCRIPTION_STATUSES, 'suspended'] as const
export type TenantStatus = (typeof TENANT_STATUSES)[number]

export interface TenantSummary {
  id: string
  name: string
  slug: string
  createdAt: Date
  status: TenantStatus
  /** Business type key (e.g. `barberia`), or null when none was chosen yet. */
  vertical: string | null
  /** Email of the first owner, or null when the organization has none. */
  ownerEmail: string | null
  /** The plan version the tenant is on, or null without a plan (no limits apply). */
  plan: { id: string; code: string; name: string; version: number; outdated: boolean } | null
}

export interface TenantListFilter {
  status?: TenantStatus
  /** A plan id, or `none` for tenants without a plan. */
  plan?: string
  vertical?: string
  /** Matches name, slug or an owner's email, case-insensitive, anywhere in the text. */
  query?: string
  page: number
  pageSize: number
}

export interface TenantPage {
  items: TenantSummary[]
  page: number
  pageSize: number
  total: number
  /** Business types in use, for the filter. */
  verticals: string[]
}

export const TENANT_PAGE_SIZE = { default: 25, max: 100 } as const

export class InvalidTenantFilterError extends Error {
  override readonly name = 'InvalidTenantFilterError'
}
/** A change to a tenant's platform state that is malformed (e.g. no reason). */
export class InvalidTenantChangeError extends Error {
  override readonly name = 'InvalidTenantChangeError'
}
/** Suspending a suspended tenant, or reactivating one that is not suspended. */
export class TenantStatusConflictError extends Error {
  override readonly name = 'TenantStatusConflictError'
  readonly code: 'already_suspended' | 'not_suspended'
  constructor(code: 'already_suspended' | 'not_suspended') {
    super(code === 'already_suspended' ? 'The tenant is already suspended' : 'The tenant is not suspended')
    this.code = code
  }
}
/** A write to a suspended tenant's data (SA-03, enforced in Postgres). Reads still work: the panel is read-only. */
export class TenantSuspendedError extends Error {
  override readonly name = 'TenantSuspendedError'
  readonly code = 'tenant_suspended'
  constructor() {
    super('The business is suspended: its data is read-only')
  }
}

/** A reason for a change that staff record (audit): 1 to 500 characters once trimmed. Throws `Invalid` (default `InvalidTenantChangeError`). */
export function parseReason(reason: unknown, Invalid: new (message: string) => Error = InvalidTenantChangeError): string {
  const r = typeof reason === 'string' ? reason.trim() : ''
  if (!r || r.length > 500) throw new Invalid('reason must have 1 to 500 characters')
  return r
}

const text = (value: unknown, field: string, max: number): string | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new InvalidTenantFilterError(`${field} must be text`)
  const v = value.trim()
  if (v.length > max) throw new InvalidTenantFilterError(`${field} must have at most ${max} characters`)
  return v || undefined
}

const positive = (value: unknown, field: string, fallback: number, max: number): number => {
  if (value === undefined || value === null || value === '') return fallback
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > max) throw new InvalidTenantFilterError(`${field} must be a whole number from 1 to ${max}`)
  return n
}

/** Checks a list request (query strings or numbers). Throws `InvalidTenantFilterError`. */
export function parseTenantListFilter(input: Record<string, unknown>): TenantListFilter {
  const status = text(input.status, 'status', 20)
  if (status !== undefined && !(TENANT_STATUSES as readonly string[]).includes(status)) {
    throw new InvalidTenantFilterError(`status must be one of ${TENANT_STATUSES.join(', ')}`)
  }
  return {
    status: status as TenantStatus | undefined,
    plan: text(input.plan, 'plan', 64),
    vertical: text(input.vertical, 'vertical', 64),
    query: text(input.query, 'query', 100),
    page: positive(input.page, 'page', 1, 1_000_000),
    pageSize: positive(input.pageSize, 'pageSize', TENANT_PAGE_SIZE.default, TENANT_PAGE_SIZE.max),
  }
}

/** Usage against one plan limit; `limit` null means unlimited (or no plan). */
export interface UsageAgainstLimit {
  used: number
  limit: number | null
}

/** SA-02: what support needs to see about one tenant. Counts only: never the content of the tenant's business data. */
export interface TenantDetail extends TenantSummary {
  usage: {
    professionals: UsageAgainstLimit
    locations: UsageAgainstLimit
    /** Appointments created this month, in the time zone of the tenant's first location (the plan limit's window). */
    bookingsThisMonth: UsageAgainstLimit
    /** Start of that month as an instant. */
    monthStart: Date
    /** The time zone of that month: the tenant's first location's, or UTC without one. */
    timeZone: string
  }
  /** Members with their tenant role. */
  staff: { userId: string; name: string; email: string; role: string; joinedAt: Date }[]
  /**
   * Latest session activity of any member (staff impersonation left out); null when none is left (sign-out deletes
   * sessions). A member of several tenants counts in each: a session does not record which tenant it worked in.
   * Approximate to the day: Better Auth refreshes a session's `updated_at` at most once a day (`updateAge`).
   */
  lastAccessAt: Date | null
  /** SA-08: when the running trial ends (null when not on trial), and whether the business ever had one. */
  trial: { endsAt: Date | null; used: boolean }
  /** Suspensions and reactivations, newest first: who, when, why (SA-03). */
  statusHistory: { at: Date; kind: 'suspended' | 'reactivated'; actor: string; reason: string }[]
  /** Plan changes, newest first: who, when, why, from which version to which. */
  subscriptionHistory: {
    at: Date
    kind: 'assigned' | 'migrated'
    from: { planCode: string; version: number } | null
    to: { planCode: string; version: number }
    actor: string
    reason: string
  }[]
}
