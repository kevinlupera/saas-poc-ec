import { z } from 'zod'

// Free plan and trial (SA-08). The API checks the policy in @saas/core.

export const TrialPolicySchema = z.object({
  days: z.number(),
  onExpiry: z.enum(['free', 'block']),
  freePlanId: z.string().nullable(),
  freePlanName: z.string().nullable(),
  freePlanIsFree: z.boolean(),
  updatedAt: z.string(),
  updatedBy: z.string(),
})
export type TrialPolicyView = z.infer<typeof TrialPolicySchema>

/** PUT /api/platform/trial-policy body. */
export const UpdateTrialPolicyRequestSchema = z.object({ days: z.number(), onExpiry: z.string(), freePlanId: z.string().nullable() })
export type UpdateTrialPolicyRequest = z.infer<typeof UpdateTrialPolicyRequestSchema>

/** POST /api/platform/tenants/{tenantId}/trial body. */
export const StartTrialRequestSchema = z.object({ planId: z.string(), reason: z.string() })
export type StartTrialRequest = z.infer<typeof StartTrialRequestSchema>
export const StartedTrialSchema = z.object({ tenantId: z.string(), endsAt: z.string() })
export type StartedTrial = z.infer<typeof StartedTrialSchema>

/** POST /api/platform/trials/run answer. */
export const TrialRunResultSchema = z.object({ notices: z.number(), movedToFree: z.number(), blocked: z.number(), failed: z.number() })
export type TrialRunResultView = z.infer<typeof TrialRunResultSchema>
