import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { BusinessProfileSchema } from '@saas/shared'
import { z } from 'zod'
import { businessProfile } from '../../utils/endpoints.ts'
import { guarded, ok, onboardingRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/tenants/{tenantId}/profile'

/** Read-only: the business's own terminology, fields, policies and services (NA-01). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'business_profile',
    {
      title: "This business's configuration",
      description: "Returns the business's terminology (what it calls professionals, clients, appointments and services), extra fields, booking policies and services. Use its words when you talk to the user. A service with `hidden: true` is internal: never offer or mention it to a client.",
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
      },
      outputSchema: BusinessProfileSchema.shape,
      annotations: { readOnlyHint: true },
    },
    ({ tenantId }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await businessProfile(ctx.onboarding, await ctx.principal(), target))
        } catch (e) {
          return onboardingRefusal(e)
        }
      }),
  )
}
