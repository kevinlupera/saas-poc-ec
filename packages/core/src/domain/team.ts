import { asEmail } from './business.ts'
import { asRole, ROLES, type Role } from './role.ts'

// The team of a business (NA-13): its members, the invitations to join it, and the professionals they are in the agenda.

/** How long an invitation can be accepted. */
export const INVITATION_DAYS = 7
/** Invitations in 24 hours, by one business and by one person across businesses: nobody sends mass email with them. */
export const MAX_INVITATIONS_PER_DAY = 20

export interface NewInvitation {
  email: string
  role: Role
}

export interface TeamMember {
  id: string
  userId: string
  name: string
  email: string
  role: string
  joinedAt: Date
  /** Their active professional record, or null when they take no appointments. Without weekly hours it offers no time. */
  professional: { id: string; hasHours: boolean } | null
}

export interface PendingInvitation extends NewInvitation {
  /** To cancel it. Null for a reader who may not: with the invited email's account, the id is what accepting takes. */
  id: string | null
  expiresAt: Date
}

export interface Team {
  members: TeamMember[]
  invitations: PendingInvitation[]
  /** Active professionals against the plan's limit (null: no limit). */
  professionals: { used: number; limit: number | null }
}

/** What the invited person sees. Without the id: accepting needs the link in the email. */
export interface ReceivedInvitation {
  businessName: string
  role: Role
  expiresAt: Date
}

export class InvalidInvitationError extends Error {
  override readonly name = 'InvalidInvitationError'
}
/** The member or invitation does not exist here. Another business's, an expired one or another person's reads the same. */
export class TeamTargetNotFoundError extends Error {
  override readonly name = 'TeamTargetNotFoundError'
}
export class AlreadyMemberError extends Error {
  override readonly name = 'AlreadyMemberError'
  readonly code = 'already_member'
  constructor() {
    super('That person is already in the team')
  }
}
export class LastOwnerError extends Error {
  override readonly name = 'LastOwnerError'
  readonly code = 'last_owner'
  constructor() {
    super('A business always keeps at least one owner')
  }
}
export class TooManyInvitationsError extends Error {
  override readonly name = 'TooManyInvitationsError'
  readonly code = 'too_many_invitations'
  constructor() {
    super(`At most ${MAX_INVITATIONS_PER_DAY} invitations in 24 hours`)
  }
}

/** Checks a role given by a caller. Throws `InvalidInvitationError`. */
export function validateRole(value: unknown): Role {
  const role = asRole(value)
  if (!role) throw new InvalidInvitationError(`role must be one of ${ROLES.join(', ')}`)
  return role
}

/** Checks and normalizes an invitation (email lowercased). Throws `InvalidInvitationError`. */
export function validateInvitation(input: Record<string, unknown>): NewInvitation {
  const email = asEmail(input.email)
  if (!email) throw new InvalidInvitationError('email must be an email address')
  return { email, role: validateRole(input.role) }
}

/**
 * Whether a member with role `actor` may invite, change or remove someone with role `target`: an owner everyone, an
 * admin everyone but owners, the rest nobody. `target` as stored, where Better Auth may list several roles.
 */
export const mayManageRole = (actor: string | null | undefined, target: string | null | undefined): boolean =>
  actor === 'owner' || (actor === 'admin' && !(target ?? '').split(',').includes('owner'))
