import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { AcceptInvitationRequestSchema, AcceptedInvitationSchema } from '@saas/shared'
import { z } from 'zod'
import { acceptInvitation } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'POST /api/invitations/acceptance'

/** Accepts an invitation (NA-13). It makes the user a member, so they confirm it. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'accept_invitation',
    {
      title: 'Accept an invitation',
      description:
        'Joins the business that invited the user. Takes the id in the link of the invitation email, which the user must provide. Tell the user which business and role (my_invitations) and call it with `confirm: true` only after they agree. This connection stays in the business it was authorized for: to act in the new one, the user connects the agent again.',
      inputSchema: {
        ...AcceptInvitationRequestSchema.shape,
        confirm: z.literal(true).describe('The user explicitly agreed to join this business.'),
      },
      outputSchema: AcceptedInvitationSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ invitationId }) =>
      guarded(async () => {
        try {
          return ok(await acceptInvitation(ctx.team, await ctx.principal(), { invitationId }))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
