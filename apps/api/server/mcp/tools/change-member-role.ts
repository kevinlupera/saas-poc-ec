import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ChangeMemberRoleRequestSchema, MemberChangeSchema } from '@saas/shared'
import { z } from 'zod'
import { changeMemberRole } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'PATCH /api/tenants/{tenantId}/members/{memberId}'

/** Changes the role of a member (NA-13). It gives or takes access, so the user confirms it. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'change_member_role',
    {
      title: "Change a member's role",
      description:
        'Changes what a member may see and do, from their next request. `profesional` puts them in the agenda; `recepcion` takes them out, their appointments staying booked (`upcomingAppointments`). Tell the user who and which role, and call it with `confirm: true` only after they agree. Needs an owner or admin; only an owner gives or takes the role of owner.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        memberId: z.string().describe('Member id, from list_team'),
        ...ChangeMemberRoleRequestSchema.shape,
        confirm: z.literal(true).describe('The user explicitly agreed to give this member this role.'),
      },
      outputSchema: MemberChangeSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ tenantId, memberId, role }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await changeMemberRole(ctx.team, await ctx.principal(), target, memberId, { role }))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
