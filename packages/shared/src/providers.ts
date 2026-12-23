import { z } from 'zod'

// Global providers (SA-17). The API checks each kind's fields in @saas/core; secrets are never sent back.

export const ProviderSchema = z.object({
  id: z.string(),
  kind: z.enum(['resend', 'smtp', 'meta_cloud', 'twilio', 's3']),
  channel: z.enum(['email', 'whatsapp', 'sms', 'storage']),
  name: z.string(),
  settings: z.record(z.string(), z.string()),
  secretHints: z.record(z.string(), z.string()),
  priority: z.number(),
  enabled: z.boolean(),
  updatedAt: z.string(),
  updatedBy: z.string(),
})
export type ProviderView = z.infer<typeof ProviderSchema>

/**
 * POST /api/platform/providers and PUT /api/platform/providers/{id} body. On PUT, no `secrets` keeps the stored ones,
 * except on a change of kind or of where they are sent (smtp host or port, s3 endpoint), which needs them again.
 */
export const ProviderRequestSchema = z.object({
  kind: z.string(),
  name: z.string(),
  settings: z.record(z.string(), z.union([z.string(), z.number()])),
  secrets: z.record(z.string(), z.string()).optional(),
  priority: z.number(),
  enabled: z.boolean(),
})
export type ProviderRequest = z.infer<typeof ProviderRequestSchema>

export const ProviderChangeSchema = z.object({ at: z.string(), actor: z.string(), summary: z.string() })
export type ProviderChangeView = z.infer<typeof ProviderChangeSchema>

export const ProviderTestRequestSchema = z.object({ to: z.string() })
export type ProviderTestRequest = z.infer<typeof ProviderTestRequestSchema>
export const ProviderTestResultSchema = z.object({ ok: z.boolean(), error: z.string().optional() })
export type ProviderTestResultView = z.infer<typeof ProviderTestResultSchema>
