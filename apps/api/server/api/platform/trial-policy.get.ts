defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'getTrialPolicy',
    summary: 'Read the trial policy',
    description:
      'Platform staff only (any staff role with a verified second factor). How long a new trial lasts and what happens when it ends without a paid plan (SA-08): the business goes back to the free plan it had, or else to the policy\'s free plan; with `free` it stays active, with `block` it is also made read-only (a suspension, as SA-03) until staff decide. The owner is told 7, 3 and 1 days before the end.',
    security: [{ sessionCookie: [] }],
    responses: {
      200: { description: 'The policy', content: { 'application/json': { schema: { $ref: '#/components/schemas/TrialPolicy' } } } },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          TrialPolicy: {
            type: 'object',
            required: ['days', 'onExpiry', 'freePlanId', 'freePlanName', 'freePlanIsFree', 'updatedAt', 'updatedBy'],
            properties: {
              days: { type: 'integer', minimum: 1, maximum: 90, description: 'Length of a new trial' },
              onExpiry: { type: 'string', enum: ['free', 'block'] },
              freePlanId: { type: 'string', description: 'The free plan (price 0): where a business with no plan of its own lands, active or suspended' },
              freePlanName: { type: 'string' },
              freePlanIsFree: { type: 'boolean', description: "Whether the free plan's current version still costs 0; if not, trials that would end on it move to its latest version that cost 0 (and, with `free`, stay active)" },
              updatedAt: { type: 'string', format: 'date-time' },
              updatedBy: { type: 'string', description: "The staff member's email, or `migration` for the seed" },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../utils/container'
import { trialPolicy } from '../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => trialPolicy(getContainer(config).trials, principal))
})
