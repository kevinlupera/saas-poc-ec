import { z } from 'zod'

// The services a business sells (NA-06). The API checks lengths and ranges in @saas/core, which names the field.

/** `fixed` and `from` (a starting price) have an amount in the smallest currency unit; `free` has none. */
const Price = z.object({ kind: z.enum(['fixed', 'from', 'free']), amountCents: z.number().nullable().optional() })

const Fields = z.object({
  name: z.string().describe('1 to 100 characters'),
  description: z.string().nullable().optional().describe('Up to 1000 characters'),
  category: z.string().nullable().optional().describe('Free text, up to 50 characters'),
  durationMin: z.number().describe('Whole minutes, 5 to 1440'),
  bufferBeforeMin: z.number().optional().describe('Whole minutes the professional stays busy before, 0 to 240. Never shown to clients'),
  bufferAfterMin: z.number().optional().describe('Whole minutes the professional stays busy after, 0 to 240. Never shown to clients'),
  price: Price.nullable().optional().describe('`fixed` or `from` (a starting price) with `amountCents`, or `free` without it; null when not set'),
  hidden: z.boolean().optional().describe('Only the business can book it; clients never see it'),
})

/** POST /api/tenants/{tenantId}/services body. */
export const CreateServiceRequestSchema = Fields
export type CreateServiceRequest = z.infer<typeof CreateServiceRequestSchema>

/** PATCH /api/tenants/{tenantId}/services/{serviceId} body: only the fields to change. */
export const UpdateServiceRequestSchema = Fields.partial().extend({ archived: z.boolean().optional().describe('true archives it (no longer bookable), false restores it') })
export type UpdateServiceRequest = z.infer<typeof UpdateServiceRequestSchema>

export const ServiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  durationMin: z.number(),
  bufferBeforeMin: z.number(),
  bufferAfterMin: z.number(),
  price: z.object({ kind: z.enum(['fixed', 'from', 'free']), amountCents: z.number().nullable() }).nullable(),
  hidden: z.boolean(),
  /** When it was archived (ISO 8601), or null while active. */
  archivedAt: z.string().nullable(),
})
export type ServiceView = z.infer<typeof ServiceSchema>

/** GET /api/tenants/{tenantId}/services. */
export const ServiceListSchema = z.object({ services: z.array(ServiceSchema) })
export type ServiceListView = z.infer<typeof ServiceListSchema>
