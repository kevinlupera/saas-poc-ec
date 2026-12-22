defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'assignTenantPlan',
    summary: "Change a tenant's plan",
    description:
      "Superadmin only, with a verified second factor. Puts the tenant on the plan's current version and records who, when and why (`reason`: 1 to 500 characters). Assigning the version the tenant already has changes and records nothing. Limits apply to the tenant's next writes.",
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', required: ['planId', 'reason'], properties: { planId: { type: 'string', format: 'uuid' }, reason: { type: 'string' } } },
        },
      },
    },
    responses: {
      200: {
        description: 'The tenant is on the plan',
        content: {
          'application/json': { schema: { type: 'object', required: ['tenantId', 'planId'], properties: { tenantId: { type: 'string' }, planId: { type: 'string' } } } },
        },
      },
      400: { description: 'Missing or too long reason' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such tenant or plan' },
    },
  },
})

import { AssignPlanRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { assignTenantPlan } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, AssignPlanRequestSchema.parse)
  return asHttpAsync(() => assignTenantPlan(getContainer(config).plans, principal, tenantId, body))
})
