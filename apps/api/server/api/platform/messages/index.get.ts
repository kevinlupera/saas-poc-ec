defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listDefaultMessages',
    summary: 'List the default messages',
    description:
      "Platform staff only (any staff role with a verified second factor). The platform's default messages to clients (SA-15), one per kind and language (es, en). A business sends its own wording first, then its template's (Spanish), then these. Variables: {cliente}, {servicio}, {fecha}, {hora}, {profesional}, {link_gestion}.",
    security: [{ sessionCookie: [] }],
    responses: {
      200: { description: 'Messages by kind, Spanish first', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/DefaultMessage' } } } } },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          DefaultMessage: {
            type: 'object',
            required: ['kind', 'locale', 'subject', 'body', 'updatedAt', 'updatedBy'],
            properties: {
              kind: { type: 'string', enum: ['confirmation', 'reminder', 'cancellation', 'rescheduled'] },
              locale: { type: 'string', enum: ['es', 'en'] },
              subject: { type: 'string', description: 'Email subject, 1 to 150 characters' },
              body: { type: 'string', description: 'Text for every channel, 1 to 1000 characters' },
              updatedAt: { type: 'string', format: 'date-time' },
              updatedBy: { type: 'string', description: "The staff member's email, or `migration` for the seed" },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listDefaultMessages } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listDefaultMessages(getContainer(config).defaultMessages, principal))
})
