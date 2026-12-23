import { z } from 'zod'

// The platform's default messages to clients (SA-15). The API checks the texts (known variables only) in @saas/core.

export const MessageKindSchema = z.enum(['confirmation', 'reminder', 'cancellation', 'rescheduled'])
export const MessageLocaleSchema = z.enum(['es', 'en'])

export const DefaultMessageSchema = z.object({
  kind: MessageKindSchema,
  locale: MessageLocaleSchema,
  subject: z.string(),
  body: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string(),
})
export type DefaultMessageView = z.infer<typeof DefaultMessageSchema>

/** PUT /api/platform/messages/{kind}/{locale} body. */
export const UpdateDefaultMessageRequestSchema = z.object({ subject: z.string(), body: z.string() })
export type UpdateDefaultMessageRequest = z.infer<typeof UpdateDefaultMessageRequestSchema>

export const DefaultMessageChangeSchema = z.object({ subject: z.string(), body: z.string(), actor: z.string(), at: z.string() })
export type DefaultMessageChangeView = z.infer<typeof DefaultMessageChangeSchema>
