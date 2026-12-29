import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { MemberChangeSchema } from '@saas/shared'
import { z } from 'zod'
import { removeMember } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'DELETE /api/tenants/{tenantId}/members/{memberId}'

/** Removes a member (NA-13). Their access ends at once, so the user confirms it. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'remove_member',
    {
      title: 'Remove a member',
      description:
        "Ends a member's access to the business at once. A professional stops being bookable; their appointments stay booked (`upcomingAppointments`: tell the user, someone has to attend them). Tell the user who will be removed and call it with `confirm: true` only after they agree. Needs an owner or admin; only an owner removes an owner.",
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        memberId: z.string().describe('Member id, from list_team'),
        confirm: z.literal(true).describe('The user explicitly agreed to remove this member.'),
      },
      outputSchema: MemberChangeSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ tenantId, memberId }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await removeMember(ctx.team, await ctx.principal(), target, memberId))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
