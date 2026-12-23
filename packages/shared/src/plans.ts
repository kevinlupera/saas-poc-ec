import { z } from 'zod'

// Platform plans (SA-07). Shape only: the API validates the rules (ranges, codes) in @saas/core.

const count = z.number().int()
/** A plan version's terms. Limits are null for unlimited; price in the smallest currency unit. */
export const PlanTermsSchema = z.object({
  priceCents: count,
  currency: z.string(),
  maxProfessionals: count.nullable(),
  maxLocations: count.nullable(),
  maxBookingsPerMonth: count.nullable(),
  whatsappCredits: count,
  smsCredits: count,
  modules: z.array(z.string()),
})
export type PlanTermsInput = z.infer<typeof PlanTermsSchema>

/** POST /api/platform/plans body. */
export const CreatePlanRequestSchema = z.object({ code: z.string(), name: z.string(), terms: PlanTermsSchema })
export type CreatePlanRequest = z.infer<typeof CreatePlanRequestSchema>

/** PUT /api/platform/plans/{planId} body: publishes a new version (tenants keep theirs until migrated). */
export const PublishPlanVersionRequestSchema = z.object({ name: z.string(), terms: PlanTermsSchema })
export type PublishPlanVersionRequest = z.infer<typeof PublishPlanVersionRequestSchema>

/** POST /api/platform/plans/{planId}/migrations and PUT /api/platform/tenants/{tenantId}/plan carry a reason. */
export const MigratePlanRequestSchema = z.object({ reason: z.string() })
export const AssignPlanRequestSchema = z.object({ planId: z.string(), reason: z.string() })
export type AssignPlanRequest = z.infer<typeof AssignPlanRequestSchema>

export const PlanSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  current: PlanTermsSchema.extend({ id: z.string(), version: z.number(), createdAt: z.string() }),
  subscribers: z.object({ current: z.number(), outdated: z.number() }),
})
export type PlanView = z.infer<typeof PlanSchema>

/** 402 body when a write needs more than the tenant's plan allows. */
export const PlanLimitReachedSchema = z.object({
  code: z.literal('plan_limit_reached'),
  limit: z.enum(['maxProfessionals', 'maxLocations', 'maxBookingsPerMonth']),
  message: z.string(),
})
export type PlanLimitReached = z.infer<typeof PlanLimitReachedSchema>
