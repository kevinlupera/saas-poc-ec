import { z } from 'zod'
import { OwnerEmailResultSchema } from './businesses.ts'

// The team of a business and the invitations to join it (NA-13). The API checks the email and the role in @saas/core.

const RoleSchema = z.enum(['owner', 'admin', 'recepcion', 'profesional'])
const role = z.string().describe('`owner`, `admin`, `recepcion` or `profesional`. Only an owner names owners')

/** POST /api/tenants/{tenantId}/invitations body. */
export const InviteMemberRequestSchema = z.object({ email: z.string().describe('The email the person signs in with'), role })
export type InviteMemberRequest = z.infer<typeof InviteMemberRequestSchema>

/** The invitation stands whatever became of its email; inviting again sends it again. */
export const InvitedMemberSchema = z.object({
  id: z.string(),
  expiresAt: z.string(),
  email: OwnerEmailResultSchema.describe('`uncertain`: it may still arrive; inviting again voids the earlier link'),
  professionalsFull: z.boolean().describe('The plan has no place for another professional now: one could not accept until there is'),
})
export type InvitedMemberView = z.infer<typeof InvitedMemberSchema>

export const CancelledInvitationSchema = z.object({ id: z.string(), status: z.literal('cancelled') })
export type CancelledInvitationView = z.infer<typeof CancelledInvitationSchema>

/** GET /api/tenants/{tenantId}/team. */
export const TeamSchema = z.object({
  members: z.array(
    z.object({
      id: z.string(),
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role: z.string(),
      joinedAt: z.string(),
      professional: z.object({ id: z.string(), hasHours: z.boolean().describe('Without weekly hours they offer no time') }).nullable().describe('Null when they take no appointments'),
    }),
  ),
  invitations: z.array(z.object({ id: z.string().nullable().describe('To cancel it; null when the caller may not (an admin, on an invitation as owner)'), email: z.string(), role: RoleSchema, expiresAt: z.string() })),
  professionals: z.object({ used: z.number(), limit: z.number().nullable() }).describe('Active professionals against the limit of the plan (null: no limit)'),
})
export type TeamView = z.infer<typeof TeamSchema>

/** PATCH /api/tenants/{tenantId}/members/{memberId} body. */
export const ChangeMemberRoleRequestSchema = z.object({ role })
export type ChangeMemberRoleRequest = z.infer<typeof ChangeMemberRoleRequestSchema>

/** What a change of role or a removal leaves behind. */
export const MemberChangeSchema = z.object({ upcomingAppointments: z.number().describe('Appointments still to come of a professional who left the agenda: they stay booked') })
export type MemberChangeView = z.infer<typeof MemberChangeSchema>

/** GET /api/invitations: without anything that lets the reader accept, which takes the link in the email. */
export const ReceivedInvitationsSchema = z.object({ invitations: z.array(z.object({ businessName: z.string(), role: RoleSchema, expiresAt: z.string() })) })
export type ReceivedInvitationsView = z.infer<typeof ReceivedInvitationsSchema>

/** POST /api/invitations/acceptance body. In the body, not the path: paths are logged. */
export const AcceptInvitationRequestSchema = z.object({ invitationId: z.string().describe('From the link in the invitation email, after `#invitacion=`') })
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>

export const AcceptedInvitationSchema = z.object({ tenantId: z.string() })
export type AcceptedInvitationView = z.infer<typeof AcceptedInvitationSchema>
