// Plans (SA-07): what a tenant pays and what it may use. A plan's terms are versioned: editing a plan
// publishes a new version, and a tenant keeps the version it subscribed to until staff migrate it explicitly.

/** Limits that the backend enforces. `null` means unlimited. */
export const PLAN_LIMITS = ['maxProfessionals', 'maxLocations', 'maxBookingsPerMonth'] as const
export type PlanLimit = (typeof PLAN_LIMITS)[number]

/** The terms of one plan version. Immutable once published. */
export interface PlanTerms {
  /** Price per month in the smallest unit of `currency` (cents for USD). */
  priceCents: number
  /** ISO 4217 code, upper case. */
  currency: string
  maxProfessionals: number | null
  maxLocations: number | null
  /** Appointments created per calendar month (time zone of the tenant's first location), cancelled ones included. */
  maxBookingsPerMonth: number | null
  /** Messages included per month. Consumed when WhatsApp and SMS sending exist. */
  whatsappCredits: number
  smsCredits: number
  /** Module keys included in the plan. */
  modules: string[]
}

export interface PlanVersion extends PlanTerms {
  id: string
  version: number
  createdAt: Date
}

export interface Plan {
  id: string
  code: string
  name: string
  current: PlanVersion
  /** Tenants on the current version, and on an older one (kept until migrated). */
  subscribers: { current: number; outdated: number }
}

/** Plan code: lower case letters, digits and dashes, 2 to 40 chars, starting with a letter or digit. */
export const PLAN_CODE = /^[a-z0-9][a-z0-9-]{1,39}$/
/** Module key: same shape as a plan code. */
export const MODULE_KEY = PLAN_CODE
const CURRENCY = /^[A-Z]{3}$/
/** Upper bound of every count and of the price: fits a Postgres `integer`. */
export const PLAN_MAX_INT = 2_147_483_647

export class InvalidPlanError extends Error {
  override readonly name = 'InvalidPlanError'
}
export class PlanNotFoundError extends Error {
  override readonly name = 'PlanNotFoundError'
}
export class PlanCodeTakenError extends Error {
  override readonly name = 'PlanCodeTakenError'
}
/** The tenant (organization) does not exist. Only platform staff can get it: tenants never name another one. */
export class TenantNotFoundError extends Error {
  override readonly name = 'TenantNotFoundError'
}

/** A write that a plan limit forbids (rule enforced in Postgres, mapped by the adapters). */
export class PlanLimitReachedError extends Error {
  override readonly name = 'PlanLimitReachedError'
  readonly code = 'plan_limit_reached'
  readonly limit: PlanLimit
  constructor(limit: PlanLimit) {
    super(`The plan limit ${limit} is reached`)
    this.limit = limit
  }
}

const count = (value: unknown, field: string, nullable: boolean): number | null => {
  if (value === null && nullable) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > PLAN_MAX_INT) {
    throw new InvalidPlanError(`${field} must be a whole number from 0 to ${PLAN_MAX_INT}${nullable ? ', or null for unlimited' : ''}`)
  }
  return value
}

/** Checks and normalizes plan terms (currency upper case, modules sorted and unique). Throws `InvalidPlanError`. */
export function validatePlanTerms(input: PlanTerms): PlanTerms {
  const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : ''
  if (!CURRENCY.test(currency)) throw new InvalidPlanError('currency must be an ISO 4217 code such as USD')
  if (!Array.isArray(input.modules) || !input.modules.every((m) => typeof m === 'string' && MODULE_KEY.test(m))) {
    throw new InvalidPlanError('modules must be keys of lower case letters, digits and dashes')
  }
  return {
    priceCents: count(input.priceCents, 'priceCents', false)!,
    currency,
    maxProfessionals: count(input.maxProfessionals, 'maxProfessionals', true),
    maxLocations: count(input.maxLocations, 'maxLocations', true),
    maxBookingsPerMonth: count(input.maxBookingsPerMonth, 'maxBookingsPerMonth', true),
    whatsappCredits: count(input.whatsappCredits, 'whatsappCredits', false)!,
    smsCredits: count(input.smsCredits, 'smsCredits', false)!,
    modules: [...new Set(input.modules)].sort(),
  }
}

/** Checks a plan code and name. Throws `InvalidPlanError`. */
export function validatePlanIdentity(input: { code: string; name: string }): { code: string; name: string } {
  const code = typeof input.code === 'string' ? input.code.trim() : ''
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!PLAN_CODE.test(code)) throw new InvalidPlanError('code must be 2 to 40 lower case letters, digits or dashes')
  if (!name || name.length > 100) throw new InvalidPlanError('name must have 1 to 100 characters')
  return { code, name }
}
