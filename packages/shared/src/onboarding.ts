import { z } from 'zod'
import { TemplateContentSchema } from './templates.ts'

// Owners registering their business and choosing its type (NA-01). The API checks the fields in @saas/core.

const Preloaded = TemplateContentSchema.pick({ terminology: true, services: true, fields: true, policies: true })

/** GET /api/business-types: what an owner can pick, with what each preloads. */
export const BusinessTypeSchema = Preloaded.extend({ key: z.string(), name: z.string() })
export type BusinessTypeView = z.infer<typeof BusinessTypeSchema>

/** POST /api/tenants body. */
export const RegisterBusinessRequestSchema = z.object({ name: z.string(), slug: z.string(), templateKey: z.string() })
export type RegisterBusinessRequest = z.infer<typeof RegisterBusinessRequestSchema>

/** PUT /api/tenants/{tenantId}/template body. */
export const ChangeTemplateRequestSchema = z.object({ templateKey: z.string() })
export type ChangeTemplateRequest = z.infer<typeof ChangeTemplateRequestSchema>

/** GET /api/tenants/{tenantId}/profile: the business's own configuration. */
export const BusinessProfileSchema = z.object({
  tenantId: z.string(),
  name: z.string(),
  slug: z.string(),
  templateKey: z.string().nullable(),
  terminology: Preloaded.shape.terminology.nullable(),
  fields: Preloaded.shape.fields,
  policies: Preloaded.shape.policies.nullable(),
  services: z.array(z.object({ id: z.string(), name: z.string(), durationMin: z.number(), hidden: z.boolean().describe('Only the business can book it: never offer or mention it to a client') })),
  canChangeTemplate: z.boolean(),
})
export type BusinessProfileView = z.infer<typeof BusinessProfileSchema>
