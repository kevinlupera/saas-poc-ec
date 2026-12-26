import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ReceivedInvitationsSchema } from '@saas/shared'
import { receivedInvitations } from '../../utils/endpoints.ts'
import { guarded, ok, teamRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/invitations'

/** The pending invitations of the user (NA-13). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'my_invitations',
    {
      title: 'Invitations waiting for the user',
      description:
        'Businesses that invited the user to their team, with the role and when each invitation expires. To accept one the user needs the link in its email.',
      inputSchema: {},
      outputSchema: ReceivedInvitationsSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () =>
      guarded(async () => {
        try {
          return ok(await receivedInvitations(ctx.team, await ctx.principal()))
        } catch (e) {
          return teamRefusal(e)
        }
      }),
  )
}
