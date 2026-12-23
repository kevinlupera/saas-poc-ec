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

/** `emailSent` false: the business exists, but the owner's email could not be sent; staff send it again. */
export const CreatedBusinessSchema = z.object({ tenantId: z.string(), ownerEmail: z.string(), ownerHasPassword: z.boolean(), emailSent: z.boolean() })
export type CreatedBusinessView = z.infer<typeof CreatedBusinessSchema>

export const OwnerInvitationSchema = z.object({ ownerEmail: z.string(), ownerHasPassword: z.boolean(), emailSent: z.boolean() })
export type OwnerInvitationView = z.infer<typeof OwnerInvitationSchema>
