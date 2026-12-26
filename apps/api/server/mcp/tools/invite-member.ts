import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InviteMemberRequestSchema, InvitedMemberSchema } from '@saas/shared'
import { z } from 'zod'
import { inviteMember } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'POST /api/tenants/{tenantId}/invitations'

/** Invites someone to the team (NA-13). It gives access, so the user confirms it. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'invite_member',
    {
      title: 'Invite someone to the team',
      description:
        "Emails someone an invitation to join the business with a role. It gives access to the business's data: tell the user the exact email and role, and call it with `confirm: true` only after they agree. Inviting the same email again replaces the invitation and sends the email again. `email` says whether it went out; `professionalsFull` that the plan has no place for another professional. Needs an owner or admin; only an owner invites owners.",
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        ...InviteMemberRequestSchema.shape,
        confirm: z.literal(true).describe('The user explicitly agreed to give this role to this email.'),
      },
      outputSchema: InvitedMemberSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ tenantId, email, role }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await inviteMember(ctx.team, await ctx.principal(), target, { email, role }))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
