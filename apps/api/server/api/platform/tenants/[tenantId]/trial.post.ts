defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'startTenantTrial',
    summary: 'Start a trial for a tenant',
    description:
      "Superadmin only, with a verified second factor. Puts the business on a plan's current version as a trial for the policy's days, recorded in its plan history with `reason` (1 to 500 characters). Only a business with no plan or on a plan that costs 0, not suspended, and once. Assigning it a plan later ends the trial.",
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': { schema: { type: 'object', required: ['planId', 'reason'], properties: { planId: { type: 'string' }, reason: { type: 'string' } } } },
      },
    },
    responses: {
      200: {
        description: 'Started',
        content: {
          'application/json': {
            schema: { type: 'object', required: ['tenantId', 'endsAt'], properties: { tenantId: { type: 'string' }, endsAt: { type: 'string', format: 'date-time' } } },
          },
        },
      },
      400: { description: 'Missing or too long reason' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such tenant or plan' },
      409: { description: '`trial_already_used` (one trial per business), `paid_plan` (on a plan that costs money: the trial would replace it) or `tenant_suspended`' },
    },
  },
})

import { StartTrialRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { startTrial } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, StartTrialRequestSchema.parse)
  return asHttpAsync(() => startTrial(getContainer(config).trials, principal, tenantId, body))
})
