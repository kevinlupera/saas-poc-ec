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

const usage = z.object({ used: z.number(), limit: z.number().nullable() })

/** GET /api/platform/tenants/{tenantId}: what support needs about one tenant (SA-02). */
export const TenantDetailSchema = TenantSummarySchema.extend({
  usage: z.object({ professionals: usage, locations: usage, bookingsThisMonth: usage, monthStart: z.string(), timeZone: z.string() }),
  staff: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string(), role: z.string(), joinedAt: z.string() })),
  lastAccessAt: z.string().nullable(),
  trial: z.object({ endsAt: z.string().nullable(), used: z.boolean() }),
  statusHistory: z.array(z.object({ at: z.string(), kind: z.enum(['suspended', 'reactivated']), actor: z.string(), reason: z.string() })),
  subscriptionHistory: z.array(
    z.object({
      at: z.string(),
      kind: z.enum(['assigned', 'migrated']),
      from: z.object({ planCode: z.string(), version: z.number() }).nullable(),
      to: z.object({ planCode: z.string(), version: z.number() }),
      actor: z.string(),
      reason: z.string(),
    }),
  ),
})
export type TenantDetailView = z.infer<typeof TenantDetailSchema>

/** POST /api/platform/tenants/{tenantId}/suspension and /reactivation body (SA-03). */
export const TenantStatusChangeRequestSchema = z.object({ reason: z.string() })

/** 423 body when a suspended tenant tries to write (SA-03). */
export const TenantSuspendedSchema = z.object({ code: z.literal('tenant_suspended'), message: z.string() })
export type TenantSuspended = z.infer<typeof TenantSuspendedSchema>
