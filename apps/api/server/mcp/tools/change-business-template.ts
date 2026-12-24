import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { BusinessProfileSchema, ChangeTemplateRequestSchema } from '@saas/shared'
import { z } from 'zod'
import { changeBusinessTemplate } from '../../utils/endpoints.ts'
import { guarded, ok, onboardingRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'PUT /api/tenants/{tenantId}/template'

/** Changes the business type before the first booking (NA-01). It overwrites configuration, so the user confirms it. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'change_business_template',
    {
      title: "Change this business's type",
      description:
        'Replaces the terminology, fields, policies and untouched sample services with those of another business type (`templateKey`, from business_types). Only before the first appointment. It overwrites the current configuration: tell the user what will be replaced and call it with `confirm: true` only after they agree.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        ...ChangeTemplateRequestSchema.shape,
        confirm: z.literal(true).describe('The user explicitly agreed to replace the current configuration.'),
      },
      outputSchema: BusinessProfileSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ tenantId, templateKey }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await changeBusinessTemplate(ctx.onboarding, await ctx.principal(), target, { templateKey }))
        } catch (e) {
          return onboardingRefusal(e)
        }
      }),
  )
}
