defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'getDefaultMessageHistory',
    summary: "A default message's history",
    description: 'Platform staff only (any staff role with a verified second factor). Every text one default message has had, newest first, with who set it and when.',
    security: [{ sessionCookie: [] }],
    parameters: [
      { in: 'path', name: 'kind', required: true, schema: { type: 'string', enum: ['confirmation', 'reminder', 'cancellation', 'rescheduled'] } },
      { in: 'path', name: 'locale', required: true, schema: { type: 'string', enum: ['es', 'en'] } },
    ],
    responses: {
      200: {
        description: 'Changes, newest first',
        content: {
          'application/json': {
            schema: {
              type: 'array',
              items: {
                type: 'object',
                required: ['subject', 'body', 'actor', 'at'],
                properties: { subject: { type: 'string' }, body: { type: 'string' }, actor: { type: 'string' }, at: { type: 'string', format: 'date-time' } },
              },
            },
          },
        },
      },
      400: { description: 'Unknown kind or language' },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
  },
})

import { getContainer } from '../../../../../utils/container'
import { defaultMessageHistory } from '../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const kind = getRouterParam(event, 'kind') ?? ''
  return asHttpAsync(() => defaultMessageHistory(getContainer(config).defaultMessages, principal, kind, getRouterParam(event, 'locale') ?? ''))
})
