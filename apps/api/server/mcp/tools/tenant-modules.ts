import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { enabledModules } from '../../utils/endpoints.ts'
import { guarded, ok, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/tenants/{tenantId}/modules'

/** Read-only: which modules the business has on, so the agent skips what it does not have (SA-14). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'tenant_modules',
    {
      title: "This business's enabled modules",
      description: 'Returns the keys of the modules that are on for the business (for example api-access). Features of other modules are not available to it.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
      },
      outputSchema: { tenantId: z.string(), modules: z.array(z.string()) },
      annotations: { readOnlyHint: true },
    },
    ({ tenantId }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        return ok(await enabledModules(ctx.modules, await ctx.principal(), target))
      }),
  )
}
