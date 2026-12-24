import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { BusinessTypeSchema } from '@saas/shared'
import { z } from 'zod'
import { businessTypes } from '../../utils/endpoints.ts'
import { guarded, ok, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'GET /api/business-types'

/** Read-only: the business types an owner can choose (NA-01). */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'business_types',
    {
      title: 'Business types',
      description: 'Lists the business types to choose from when registering a business, with the terminology, sample services, fields and policies each one preloads.',
      inputSchema: {},
      outputSchema: { types: z.array(BusinessTypeSchema) },
      annotations: { readOnlyHint: true },
    },
    () => guarded(async () => ok(await businessTypes(ctx.onboarding, await ctx.principal()))),
  )
}
