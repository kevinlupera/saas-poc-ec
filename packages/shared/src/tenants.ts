import { z } from 'zod'

// Tenants as platform staff see them (SA-01 onward).

export const TenantStatusSchema = z.enum(['trial', 'active', 'past_due', 'suspended'])
export type TenantStatusView = z.infer<typeof TenantStatusSchema>

export const TenantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  createdAt: z.string(),
  status: TenantStatusSchema,
  vertical: z.string().nullable(),
  ownerEmail: z.string().nullable(),
  plan: z.object({ id: z.string(), code: z.string(), name: z.string(), version: z.number(), outdated: z.boolean() }).nullable(),
})
export type TenantSummaryView = z.infer<typeof TenantSummarySchema>

/** GET /api/platform/tenants response: one page and the total of matches. */
export const TenantPageSchema = z.object({
  items: z.array(TenantSummarySchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
  verticals: z.array(z.string()),
})
export type TenantPageView = z.infer<typeof TenantPageSchema>
