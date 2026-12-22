defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'publishPlanVersion',
    summary: 'Publish a new version of a plan',
    description:
      'Superadmin only, with a verified second factor. Publishes new terms (and name) as the next version, which new subscribers get. Tenants on an older version keep it until they are migrated explicitly (`migratePlanSubscribers`).',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'planId', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', required: ['name', 'terms'], properties: { name: { type: 'string' }, terms: { $ref: '#/components/schemas/PlanTerms' } } },
        },
      },
    },
    responses: {
      200: { description: 'The plan with its new current version', content: { 'application/json': { schema: { $ref: '#/components/schemas/Plan' } } } },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such plan' },
    },
  },
})

import { PublishPlanVersionRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { publishPlanVersion } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, PublishPlanVersionRequestSchema.parse)
  return asHttpAsync(() => publishPlanVersion(getContainer(config).plans, principal, getRouterParam(event, 'planId') ?? '', body))
})
