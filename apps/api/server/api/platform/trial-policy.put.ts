defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'updateTrialPolicy',
    summary: 'Change the trial policy',
    description:
      'Superadmin only, with a verified second factor. Applies to trials that end from now on, also ones already running; a running trial keeps its end date. The free plan must cost 0 in its current version.',
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['days', 'onExpiry', 'freePlanId'],
            properties: { days: { type: 'integer' }, onExpiry: { type: 'string', enum: ['free', 'block'] }, freePlanId: { type: 'string', nullable: true } },
          },
        },
      },
    },
    responses: {
      200: { description: 'The policy as stored', content: { 'application/json': { schema: { $ref: '#/components/schemas/TrialPolicy' } } } },
      400: { description: 'Days outside 1 to 90, an unknown action, or `free` without a plan' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such plan' },
      409: { description: '`plan_not_free`: the plan costs money' },
    },
  },
})

import { UpdateTrialPolicyRequestSchema } from '@saas/shared'
import { getContainer } from '../../utils/container'
import { updateTrialPolicy } from '../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, UpdateTrialPolicyRequestSchema.parse)
  return asHttpAsync(() => updateTrialPolicy(getContainer(config).trials, principal, body))
})
