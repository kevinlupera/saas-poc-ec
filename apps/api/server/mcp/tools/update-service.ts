import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ServiceSchema, UpdateServiceRequestSchema } from '@saas/shared'
import { z } from 'zod'
import { updateService } from '../../utils/endpoints.ts'
import { guarded, ok, serviceRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'PATCH /api/tenants/{tenantId}/services/{serviceId}'

/** Changes, archives or restores a service (NA-06). Nothing is deleted and archiving is reversible: no confirmation. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'update_service',
    {
      title: "Change, archive or restore a service",
      description:
        'Changes only the fields given of a service (`serviceId`, from list_services). `archived: true` retires it so it can no longer be booked; `archived: false` restores it. Appointments already booked keep their times.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        serviceId: z.string().describe('From list_services.'),
        ...UpdateServiceRequestSchema.shape,
      },
      outputSchema: ServiceSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ tenantId, serviceId, ...body }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await updateService(ctx.services, await ctx.principal(), target, serviceId, body))
        } catch (e) {
          return serviceRefusal(e)
        }
      }),
  )
}
