import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ScheduleSchema } from '@saas/shared'
import { z } from 'zod'
import { getSchedule } from '../../utils/endpoints.ts'
import { guarded, ok, scheduleRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/tenants/{tenantId}/schedule'

/** Read-only: opening hours and the weekly hours of the professionals the caller may see (NA-14). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'get_schedule',
    {
      title: "This business's weekly hours",
      description:
        'Returns the opening hours of the business and the weekly hours of its professionals, with their ids, in local time of `timeZone`. A professional role sees only their own. These are working hours, not free times: appointments are not taken into account.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
      },
      outputSchema: ScheduleSchema.shape,
      annotations: { readOnlyHint: true },
    },
    ({ tenantId }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await getSchedule(ctx.schedules, await ctx.principal(), target))
        } catch (e) {
          return scheduleRefusal(e)
        }
      }),
  )
}
