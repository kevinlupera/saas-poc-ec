defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'providerHistory',
    summary: "A global provider's changes",
    description: 'Platform staff only (any staff role with a verified second factor). Who changed what and when (SA-17), newest first, never with a credential.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'providerId', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      200: {
        description: 'Changes, newest first',
        content: {
          'application/json': {
            schema: {
              type: 'array',
              items: { type: 'object', required: ['at', 'actor', 'summary'], properties: { at: { type: 'string', format: 'date-time' }, actor: { type: 'string' }, summary: { type: 'string' } } },
            },
          },
        },
      },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
      404: { description: 'No such provider' },
    },
  },
})

import { getContainer } from '../../../../utils/container'
import { providerHistory } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => providerHistory(getContainer(config).providers, principal, getRouterParam(event, 'providerId') ?? ''))
})
