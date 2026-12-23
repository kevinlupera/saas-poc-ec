import type { NewBusiness } from '../../../domain/business.ts'

export interface CreatedBusiness {
  tenantId: string
  owner: BusinessOwner
}

export interface BusinessOwner {
  userId: string
  email: string
  name: string
  /** False for an account made for this business that nobody has set a password for yet. */
  hasPassword: boolean
}

/** Driven port: creates a business and its owner (SA-05). Platform data: callers authorize first. */
export interface BusinessProvisioning {
  /**
   * One transaction: the organization, its owner (a new verified account, or the existing account with that email),
   * its platform account (business type and template version), its plan (or trial until `trialEndsAt`) with a
   * history row, and the template's sample services in the business's own catalog. Nothing is created when the
   * email's account was never verified (`'owner_unverified'`).
   */
  create(input: NewBusiness & { actorId: string; trialEndsAt: Date | null }): Promise<CreatedBusiness | 'slug_taken' | 'plan_not_found' | 'template_not_found' | 'owner_unverified'>
  /** The business's first owner, for a new invitation; `'tenant_not_found'` for an unknown business. */
  firstOwner(tenantId: string): Promise<{ owner: BusinessOwner | null; businessName: string } | 'tenant_not_found'>
}

/** Driven port: the owner's email (SA-05). */
export interface OwnerInvitations {
  /**
   * A link to set a password when the owner has none (it works for days, then the owner can ask for a reset), or a
   * note to sign in when the account already has one. Never throws: a failed link or send is logged and answers
   * false, so staff are told to send it again (the business already exists).
   */
  invite(input: { owner: BusinessOwner; businessName: string; /** True right after staff created the business; false when sent again. */ justCreated: boolean }): Promise<boolean>
}
