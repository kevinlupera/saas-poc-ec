import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CreateServiceRequestSchema, ServiceSchema } from '@saas/shared'
import { z } from 'zod'
import { createService } from '../../utils/endpoints.ts'
import { guarded, ok, serviceRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'POST /api/tenants/{tenantId}/services'

/** Adds a service to the catalog (NA-06). Archiving it undoes it. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'create_service',
    {
      title: "Create a service",
      description:
        'Creates a service the business sells: name, duration, and optionally description, category, price, buffers and whether it is hidden from clients. Needs permission to change the business settings.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        ...CreateServiceRequestSchema.shape,
      },
      outputSchema: ServiceSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ tenantId, ...body }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await createService(ctx.services, await ctx.principal(), target, body))
        } catch (e) {
          return serviceRefusal(e)
        }
      }),
  )
}
