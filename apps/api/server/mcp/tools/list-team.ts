import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TeamSchema } from '@saas/shared'
import { z } from 'zod'
import { listTeam } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/tenants/{tenantId}/team'

/** The team of a business (NA-13). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'list_team',
    {
      title: 'The team of this business',
      description:
        'Members with their role, pending invitations, and how many professionals the plan still allows. Needs an owner or admin.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
      },
      outputSchema: TeamSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ tenantId }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await listTeam(ctx.team, await ctx.principal(), target))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
