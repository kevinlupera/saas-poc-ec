// Assisted business creation (SA-05): staff create a business for a customer they sold to, from a vertical template
// and a plan; its owner gets an email to set a password (or, with an account already, to sign in).

export interface NewBusiness {
  name: string
  /** The organization slug: lowercase letters, digits and hyphens, 3 to 50, no hyphen at either end. */
  slug: string
  ownerEmail: string
  ownerName: string
  /** The vertical template's key (`barberia`, ...): the business starts from its current version. */
  templateKey: string
  planId: string
  /** Start on the plan as the business's one trial (SA-08) instead of a regular subscription. */
  trial: boolean
  reason: string
}

export class InvalidBusinessError extends Error {
  override readonly name = 'InvalidBusinessError'
}
/** Another business already has the slug. */
export class BusinessSlugTakenError extends Error {
  override readonly name = 'BusinessSlugTakenError'
  readonly code = 'slug_taken' as const
  constructor() {
    super('Another business already has this slug')
  }
}
/**
 * The owner's email has an account nobody verified: whoever signed it up may not be the customer, so it does not
 * become an owner. The customer verifies it by signing in (a verification email goes out), or staff use another email.
 */
export class OwnerUnverifiedError extends Error {
  override readonly name = 'OwnerUnverifiedError'
  readonly code = 'owner_unverified' as const
  constructor() {
    super('The owner email has an account that was never verified')
  }
}
/** Whoever registers a business already owns one (NA-01): self-registration gives one business per account. */
export class AlreadyOwnerError extends Error {
  override readonly name = 'AlreadyOwnerError'
  readonly code = 'already_owner' as const
  constructor() {
    super('This account already owns a business')
  }
}
/** The business type can only change before the first booking (NA-01). */
export class TemplateLockedError extends Error {
  override readonly name = 'TemplateLockedError'
  readonly code = 'has_appointments' as const
  constructor() {
    super('The business already has appointments: its type can no longer change')
  }
}
/** The business has no owner to invite. */
export class OwnerNotFoundError extends Error {
  override readonly name = 'OwnerNotFoundError'
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,48})[a-z0-9]$/
// Deliberately loose: one @, something on each side, a dot in the domain. The invitation proves the address.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** The email trimmed and lowercased, or undefined when it is not one. */
export const asEmail = (value: unknown): string | undefined => {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return email.length <= 254 && EMAIL.test(email) ? email : undefined
}
/** The history row says "Alta asistida: " before the staff reason, within its 500 characters. */
const MAX_REASON = 450

const text = (value: unknown, field: string, max: number) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v || v.length > max) throw new InvalidBusinessError(`${field} must have 1 to ${max} characters`)
  return v
}

/** What an owner gives to register their own business (NA-01). */
export type BusinessRegistration = Pick<NewBusiness, 'name' | 'slug' | 'templateKey'>

export const validateTemplateKey = (value: unknown) => text(value, 'templateKey', 40)

/** Checks and normalizes a registration (slug lowercased). Throws `InvalidBusinessError`. */
export function validateRegistration(input: Record<string, unknown>): BusinessRegistration {
  const slug = typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : ''
  if (!SLUG.test(slug)) throw new InvalidBusinessError('slug must have 3 to 50 lowercase letters, digits or hyphens, not starting or ending with a hyphen')
  return { name: text(input.name, 'name', 100), slug, templateKey: validateTemplateKey(input.templateKey) }
}

/** Checks and normalizes a new business (slug and email lowercased). Throws `InvalidBusinessError`. */
export function validateNewBusiness(input: Record<string, unknown>): NewBusiness {
  const registration = validateRegistration(input)
  const ownerEmail = asEmail(input.ownerEmail)
  if (!ownerEmail) throw new InvalidBusinessError('ownerEmail must be an email address')
  if (input.trial !== undefined && typeof input.trial !== 'boolean') throw new InvalidBusinessError('trial must be true or false')
  return {
    ...registration,
    ownerEmail,
    ownerName: text(input.ownerName, 'ownerName', 100),
    planId: text(input.planId, 'planId', 64),
    trial: input.trial === true,
    reason: text(input.reason, 'reason', MAX_REASON),
  }
}
