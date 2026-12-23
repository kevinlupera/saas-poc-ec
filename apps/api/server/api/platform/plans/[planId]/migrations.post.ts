defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'migratePlanSubscribers',
    summary: 'Move tenants to the current version of a plan',
    description:
      'Superadmin only, with a verified second factor. Every tenant on an older version of the plan moves to its current version, each with a history row (actor and reason). `reason`: 1 to 500 characters.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'planId', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } } } },
    },
    responses: {
      200: {
        description: 'How many tenants moved, and to which version (the current one when the request ran)',
        content: {
          'application/json': {
            schema: { type: 'object', required: ['migrated', 'version'], properties: { migrated: { type: 'integer' }, version: { type: 'integer' } } },
          },
        },
      },
      400: { description: 'Missing or too long reason' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such plan' },
    },
  },
})

import { MigratePlanRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { migratePlanSubscribers } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, MigratePlanRequestSchema.parse)
  return asHttpAsync(() => migratePlanSubscribers(getContainer(config).plans, principal, getRouterParam(event, 'planId') ?? '', body))
})
