import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ScheduleSchema, SetScheduleRequestSchema } from '@saas/shared'
import { z } from 'zod'
import { setProfessionalHours } from '../../utils/endpoints.ts'
import { guarded, ok, scheduleRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'PUT /api/tenants/{tenantId}/professionals/{professionalId}/schedule'

/** Replaces a professional's week (NA-14). Booked appointments stay and it can be set back: no confirmation. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'set_professional_hours',
    {
      title: "Set a professional's weekly hours",
      description:
        'Replaces the whole week of one professional: read get_schedule first and send every block, not only the changed ones. Several blocks a day make a split shift. Refused with `outside_opening_hours` when a block leaves the opening hours of the business. Appointments already booked stay.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        professionalId: z.string().describe('From get_schedule.'),
        ...SetScheduleRequestSchema.shape,
      },
      outputSchema: ScheduleSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ tenantId, professionalId, ...body }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await setProfessionalHours(ctx.schedules, await ctx.principal(), target, professionalId, body))
        } catch (e) {
          return scheduleRefusal(e)
        }
      }),
  )
}
