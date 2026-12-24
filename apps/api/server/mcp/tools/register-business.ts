import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { RegisterBusinessRequestSchema } from '@saas/shared'
import { z } from 'zod'
import { registerBusiness } from '../../utils/endpoints.ts'
import { guarded, ok, onboardingRefusal, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'POST /api/tenants'

/** Registers the user's business (NA-01). It destroys nothing, and a repeated call answers `already_owner`. */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'register_business',
    {
      title: 'Register a business',
      description:
        "Creates a business owned by the user, on the free plan, preloaded from a business type (`templateKey`, from business_types). One per user. Confirm the name, slug (3 to 50 lowercase letters, digits or hyphens) and type with the user first. This connection was authorized before the business existed: the user must connect the agent again to act in it.",
      inputSchema: RegisterBusinessRequestSchema.shape,
      outputSchema: { tenantId: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (body) =>
      guarded(async () => {
        try {
          const created = await registerBusiness(ctx.onboarding, await ctx.principal(), body)
          ctx.setTenant(created.tenantId)
          return ok(created)
        } catch (e) {
          return onboardingRefusal(e)
        }
      }),
  )
}
