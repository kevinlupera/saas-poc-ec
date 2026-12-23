import { z } from 'zod'

// Assisted business creation (SA-05). The API checks the fields in @saas/core.

/** POST /api/platform/tenants body. */
export const CreateBusinessRequestSchema = z.object({
  name: z.string(),
  slug: z.string(),
  ownerEmail: z.string(),
  ownerName: z.string(),
  templateKey: z.string(),
  planId: z.string(),
  trial: z.boolean().optional(),
  reason: z.string(),
})
export type CreateBusinessRequest = z.infer<typeof CreateBusinessRequestSchema>

/**
 * What became of the owner's email; the business exists either way. `failed`: staff send it again. `uncertain`: the
 * mail service did not confirm it, so it may still arrive, and a new one voids the earlier link.
 */
export const OwnerEmailResultSchema = z.enum(['sent', 'failed', 'uncertain'])
export const CreatedBusinessSchema = z.object({ tenantId: z.string(), ownerEmail: z.string(), ownerHasPassword: z.boolean(), email: OwnerEmailResultSchema })
export type CreatedBusinessView = z.infer<typeof CreatedBusinessSchema>

export const OwnerInvitationSchema = z.object({ ownerEmail: z.string(), ownerHasPassword: z.boolean(), email: OwnerEmailResultSchema })
export type OwnerInvitationView = z.infer<typeof OwnerInvitationSchema>
