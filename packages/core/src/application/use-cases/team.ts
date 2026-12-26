import { PlanLimitReachedError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import {
  AlreadyMemberError,
  LastOwnerError,
  mayManageRole,
  TeamTargetNotFoundError,
  TooManyInvitationsError,
  validateInvitation,
  validateRole,
  type ReceivedInvitation,
  type Team,
} from '../../domain/team.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { OwnerEmailResult } from '../ports/out/business-provisioning.ts'
import type { PlanLimitHit, TeamInvitationMailer, TeamStore } from '../ports/out/team-store.ts'
import { authorizeAction } from './authorize-action.ts'

type Refusal = 'forbidden' | 'suspended' | 'not_found' | 'last_owner' | 'already_member' | 'too_many'

/** The store's answer when it is not a refusal; throws the error each refusal stands for. */
function orThrow<R extends object | Refusal | 'ok'>(result: R): Exclude<R, Refusal | PlanLimitHit> {
  if (typeof result === 'object') {
    if ('planLimit' in result) throw new PlanLimitReachedError((result as PlanLimitHit).planLimit)
    return result as Exclude<R, Refusal | PlanLimitHit>
  }
  if (result === 'ok') return result as Exclude<R, Refusal | PlanLimitHit>
  if (result === 'forbidden') throw new ForbiddenError('Not allowed: members:invite')
  if (result === 'suspended') throw new TenantSuspendedError()
  if (result === 'last_owner') throw new LastOwnerError()
  if (result === 'already_member') throw new AlreadyMemberError()
  if (result === 'too_many') throw new TooManyInvitationsError()
  throw new TeamTargetNotFoundError('Unknown member or invitation')
}

/** A person: an API key has no user, and one that could invite would make its holder an admin. */
function authorizePerson(principal: Principal): void {
  if (principal.kind === 'apiKey') throw new ForbiddenError('Not allowed: an API key does not manage teams')
}

function authorizeTeam(principal: Principal, tenantId: string): void {
  authorizePerson(principal)
  authorizeAction(principal, 'members:invite', tenantId)
}

/** NA-13: owners and admins manage the team; the invited person accepts. Only an owner manages owners. */
export function makeTeamUseCases(store: TeamStore, mailer: TeamInvitationMailer, clock: () => Date = () => new Date()) {
  return {
    async team(principal: Principal, tenantId: string): Promise<Team> {
      authorizeTeam(principal, tenantId)
      const team = await store.team(tenantId, clock())
      return { ...team, invitations: team.invitations.map((i) => (mayManageRole(principal.role, i.role) ? i : { ...i, id: null })) }
    },

    /** Inviting again sends the email again. The invitation stands even when the email fails: `email` tells the inviter. */
    async invite(principal: Principal, tenantId: string, input: Record<string, unknown>): Promise<{ id: string; expiresAt: Date; email: OwnerEmailResult; professionalsFull: boolean }> {
      authorizeTeam(principal, tenantId)
      const invitation = validateInvitation(input)
      if (!mayManageRole(principal.role, invitation.role)) throw new ForbiddenError('Only an owner names owners')
      const { id, businessName, expiresAt, professionalsFull } = orThrow(await store.invite({ ...invitation, tenantId, actorId: principal.id, now: clock() }))
      const email = await mailer.send({ to: invitation.email, businessName, role: invitation.role, invitationId: id })
      return { id, expiresAt, email, professionalsFull }
    },

    async cancel(principal: Principal, tenantId: string, invitationId: string): Promise<void> {
      authorizeTeam(principal, tenantId)
      orThrow(await store.cancel({ tenantId, actorId: principal.id, invitationId, now: clock() }))
    },

    async changeRole(principal: Principal, tenantId: string, memberId: string, input: { role?: unknown }): Promise<{ upcomingAppointments: number }> {
      authorizeTeam(principal, tenantId)
      const role = validateRole(input.role)
      if (!mayManageRole(principal.role, role)) throw new ForbiddenError('Only an owner names owners')
      return orThrow(await store.changeRole({ tenantId, actorId: principal.id, memberId, role, now: clock() }))
    },

    async remove(principal: Principal, tenantId: string, memberId: string): Promise<{ upcomingAppointments: number }> {
      authorizeTeam(principal, tenantId)
      return orThrow(await store.remove({ tenantId, actorId: principal.id, memberId, now: clock() }))
    },

    /** The caller's own pending invitations, in any business. */
    async received(principal: Principal): Promise<ReceivedInvitation[]> {
      authorizePerson(principal)
      return await store.invitationsOf(principal.id, clock())
    },

    async accept(principal: Principal, invitationId: string): Promise<{ tenantId: string }> {
      authorizePerson(principal)
      return orThrow(await store.accept({ invitationId, userId: principal.id, sessionId: principal.sessionId, now: clock() }))
    },
  }
}

export type TeamUseCases = ReturnType<typeof makeTeamUseCases>
