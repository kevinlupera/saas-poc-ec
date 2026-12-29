import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CancelledInvitationSchema } from '@saas/shared'
import { z } from 'zod'
import { cancelInvitation } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'DELETE /api/tenants/{tenantId}/invitations/{invitationId}'

/** Cancels a pending invitation (NA-13). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'cancel_invitation',
    {
      title: 'Cancel an invitation',
      description:
        'Cancels a pending invitation, so it can no longer be accepted. Inviting again undoes it. Needs an owner or admin; only an owner cancels an invitation as owner.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        invitationId: z.string().describe('Invitation id, from list_team'),
      },
      outputSchema: CancelledInvitationSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ tenantId, invitationId }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        if (target) ctx.setTenant(target)
        try {
          return ok(await cancelInvitation(ctx.team, await ctx.principal(), target, invitationId))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
