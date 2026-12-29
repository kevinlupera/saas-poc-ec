import type { NewInvitation, ReceivedInvitation, Team } from '../../../domain/team.ts'
import type { Role } from '../../../domain/role.ts'
import type { OwnerEmailResult } from './business-provisioning.ts'

export type PlanLimitHit = { planLimit: 'maxProfessionals' | 'maxLocations' }

/**
 * Driven port: the members and invitations of a business (NA-13). Callers authorize and validate first; every write
 * reads the actor's membership again, one at a time per business, and answers `'forbidden'` when it no longer allows it.
 */
export interface TeamStore {
  team(tenantId: string, now: Date): Promise<Team>
  /** Replaces the pending invitation to that email. `professionalsFull`: the plan has no place for another professional. */
  invite(
    input: NewInvitation & { tenantId: string; actorId: string; now: Date },
  ): Promise<{ id: string; businessName: string; expiresAt: Date; professionalsFull: boolean } | 'forbidden' | 'suspended' | 'already_member' | 'too_many'>
  cancel(input: { tenantId: string; actorId: string; invitationId: string; now: Date }): Promise<'ok' | 'forbidden' | 'suspended' | 'not_found'>
  /**
   * With the role, the member's place in the agenda: `profesional` joins it, `recepcion` leaves it. Also cancels the
   * invitations the member could no longer make. `upcomingAppointments`: those left when they leave the agenda, else 0.
   */
  changeRole(
    input: { tenantId: string; actorId: string; memberId: string; role: Role; now: Date },
  ): Promise<{ upcomingAppointments: number } | PlanLimitHit | 'forbidden' | 'suspended' | 'not_found' | 'last_owner'>
  /** Ends the membership, moves the member's sessions to another business of theirs and takes them out of the agenda. */
  remove(input: { tenantId: string; actorId: string; memberId: string; now: Date }): Promise<{ upcomingAppointments: number } | 'forbidden' | 'suspended' | 'not_found' | 'last_owner'>
  /** Pending invitations to the user's verified email. */
  invitationsOf(userId: string, now: Date): Promise<ReceivedInvitation[]>
  /** Everything together or not at all. `'not_found'` also for an invitation to another email than the user's verified one. */
  accept(input: { invitationId: string; userId: string; sessionId?: string; now: Date }): Promise<{ tenantId: string } | PlanLimitHit | 'not_found' | 'suspended'>
}

/** Driven port: the invitation's email. Never throws: the invitation already exists. */
export interface TeamInvitationMailer {
  send(input: { to: string; businessName: string; role: Role; invitationId: string }): Promise<OwnerEmailResult>
}
