defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'createPlan',
    summary: 'Create a plan',
    description:
      'Superadmin only, with a verified second factor. Creates a plan at version 1. `code`: 2 to 40 lower case letters, digits or dashes, unique. `name`: 1 to 100 characters. Counts are whole numbers from 0; a null limit is unlimited.',
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['code', 'name', 'terms'],
            properties: { code: { type: 'string' }, name: { type: 'string' }, terms: { $ref: '#/components/schemas/PlanTerms' } },
          },
        },
      },
    },
    responses: {
      201: { description: 'The plan', content: { 'application/json': { schema: { $ref: '#/components/schemas/Plan' } } } },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      409: { description: '`plan_code_taken`: another plan has this code' },
    },
  },
})

import { CreatePlanRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { createPlan } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, CreatePlanRequestSchema.parse)
  const plan = await asHttpAsync(() => createPlan(getContainer(config).plans, principal, body))
  setResponseStatus(event, 201)
  return plan
})
