import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ServiceListSchema } from '@saas/shared'
import { z } from 'zod'
import { listServices } from '../../utils/endpoints.ts'
import { guarded, ok, serviceRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/tenants/{tenantId}/services'

/** Read-only: the services the business sells, with their ids for booking (NA-06). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'list_services',
    {
      title: "This business's services",
      description:
        'Returns the services of the business with duration, price, buffers and whether they are hidden. Use a service `id` with book_appointment. Buffers and hidden services are internal: never mention them to a client.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        includeArchived: z.boolean().optional().describe('Also return archived services, which cannot be booked.'),
      },
      outputSchema: ServiceListSchema.shape,
      annotations: { readOnlyHint: true },
    },
    ({ tenantId, includeArchived }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await listServices(ctx.services, await ctx.principal(), target, includeArchived === true))
        } catch (e) {
          return serviceRefusal(e)
        }
      }),
  )
}
