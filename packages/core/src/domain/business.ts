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
/** The business has no owner to invite. */
export class OwnerNotFoundError extends Error {
  override readonly name = 'OwnerNotFoundError'
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,48})[a-z0-9]$/
// Deliberately loose: one @, something on each side, a dot in the domain. The invitation proves the address.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** The history row says "Alta asistida: " before the staff reason, within its 500 characters. */
const MAX_REASON = 450

const text = (value: unknown, field: string, max: number) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v || v.length > max) throw new InvalidBusinessError(`${field} must have 1 to ${max} characters`)
  return v
}

/** Checks and normalizes a new business (slug and email lowercased). Throws `InvalidBusinessError`. */
export function validateNewBusiness(input: Record<string, unknown>): NewBusiness {
  const slug = typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : ''
  if (!SLUG.test(slug)) throw new InvalidBusinessError('slug must have 3 to 50 lowercase letters, digits or hyphens, not starting or ending with a hyphen')
  const ownerEmail = typeof input.ownerEmail === 'string' ? input.ownerEmail.trim().toLowerCase() : ''
  if (ownerEmail.length > 254 || !EMAIL.test(ownerEmail)) throw new InvalidBusinessError('ownerEmail must be an email address')
  if (input.trial !== undefined && typeof input.trial !== 'boolean') throw new InvalidBusinessError('trial must be true or false')
  return {
    name: text(input.name, 'name', 100),
    slug,
    ownerEmail,
    ownerName: text(input.ownerName, 'ownerName', 100),
    templateKey: text(input.templateKey, 'templateKey', 40),
    planId: text(input.planId, 'planId', 64),
    trial: input.trial === true,
    reason: text(input.reason, 'reason', MAX_REASON),
  }
}
