import { z } from 'zod'

// Vertical templates (SA-13). The API checks a template's content in @saas/core and answers 400 with the field in
// the message; these schemas type what it returns.

const term = z.object({ singular: z.string(), plural: z.string() })

export const TemplateContentSchema = z.object({
  terminology: z.object({ professional: term, client: term, appointment: term, service: term }),
  services: z.array(z.object({ name: z.string(), durationMin: z.number(), priceCents: z.number().nullable() })),
  fields: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      entity: z.enum(['client', 'service', 'appointment']),
      type: z.enum(['text', 'number', 'date', 'list', 'file', 'consent']),
      required: z.boolean(),
      options: z.array(z.string()).optional(),
    }),
  ),
  policies: z.object({
    minNoticeMin: z.number(),
    maxAdvanceDays: z.number(),
    slotIntervalMin: z.number(),
    manualApproval: z.boolean(),
    cancellationNoticeHours: z.number(),
    noShowAfterMin: z.number(),
    reminderHoursBefore: z.array(z.number()),
  }),
  modules: z.array(z.string()),
  messages: z.object({ confirmation: z.string(), reminder: z.string(), cancellation: z.string(), rescheduled: z.string() }).partial(),
})
export type TemplateContentView = z.infer<typeof TemplateContentSchema>

export const TemplateSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  current: z.object({ id: z.string(), version: z.number(), content: TemplateContentSchema, createdAt: z.string() }),
  businesses: z.object({ current: z.number(), outdated: z.number() }),
})
export type TemplateView = z.infer<typeof TemplateSchema>

/** GET /api/platform/templates/{templateId}: the template and every version, newest first. */
export const TemplateDetailSchema = TemplateSchema.extend({
  versions: z.array(z.object({ id: z.string(), version: z.number(), createdAt: z.string(), actor: z.string() })),
})
export type TemplateDetailView = z.infer<typeof TemplateDetailSchema>

/** POST /api/platform/templates body. `content` is checked by the API (400 names the field). */
export const CreateTemplateRequestSchema = z.object({ key: z.string(), name: z.string(), content: z.unknown() })
export type CreateTemplateRequest = z.infer<typeof CreateTemplateRequestSchema>

/** PUT /api/platform/templates/{templateId} body: publishes the next version. */
/** `baseVersionId`: the version the editor opened; publishing is refused if another was published since. */
export const PublishTemplateVersionRequestSchema = z.object({ name: z.string(), content: z.unknown(), baseVersionId: z.string() })
export type PublishTemplateVersionRequest = z.infer<typeof PublishTemplateVersionRequestSchema>
