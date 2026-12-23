defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'runTrials',
    summary: 'Run the trial job now',
    description:
      'Superadmin only, with a verified second factor. The scheduled job, started by hand: queues the 7, 3 and 1-day notices that are due (each one only once per trial) and ends the trials that are over, as the policy says. Safe to run at any time.',
    security: [{ sessionCookie: [] }],
    responses: {
      200: {
        description: 'What this run did',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['notices', 'movedToFree', 'blocked', 'failed'],
              properties: {
                notices: { type: 'integer' },
                movedToFree: { type: 'integer' },
                blocked: { type: 'integer' },
                failed: { type: 'integer', description: 'Steps that failed (logged); the next run tries them again' },
              },
            },
          },
        },
      },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { runTrials } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => runTrials(getContainer(config).trials, principal))
})
