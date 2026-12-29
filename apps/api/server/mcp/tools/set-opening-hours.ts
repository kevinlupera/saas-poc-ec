import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ScheduleSchema, SetScheduleRequestSchema } from '@saas/shared'
import { z } from 'zod'
import { setOpeningHours } from '../../utils/endpoints.ts'
import { guarded, ok, scheduleRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'PUT /api/tenants/{tenantId}/schedule'

/** Replaces the opening hours (NA-14). Booked appointments stay and it can be set back: no confirmation. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'set_opening_hours',
    {
      title: "Set the opening hours",
      description:
        'Replaces the whole week of opening hours: read get_schedule first and send every block, not only the changed ones. Refused with `professionals_outside`, naming them, while a professional works outside the new hours: change theirs first with set_professional_hours, after asking the user. Appointments already booked stay.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        ...SetScheduleRequestSchema.shape,
      },
      outputSchema: ScheduleSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ tenantId, ...body }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await setOpeningHours(ctx.schedules, await ctx.principal(), target, body))
        } catch (e) {
          return scheduleRefusal(e)
        }
      }),
  )
}
