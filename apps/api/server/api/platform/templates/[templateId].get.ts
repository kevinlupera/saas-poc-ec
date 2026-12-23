defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'getTemplate',
    summary: 'A vertical template and its versions',
    description: 'Platform staff only (any staff role with a verified second factor). The current version with its content, and every version, newest first.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'templateId', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      200: {
        description: 'The template',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              description: 'Template fields plus `versions`',
              required: ['id', 'key', 'name', 'current', 'businesses', 'versions'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                key: { type: 'string' },
                name: { type: 'string' },
                current: { $ref: '#/components/schemas/Template/properties/current' },
                businesses: { type: 'object', properties: { current: { type: 'integer' }, outdated: { type: 'integer' } } },
                versions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { id: { type: 'string' }, version: { type: 'integer' }, createdAt: { type: 'string', format: 'date-time' }, actor: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
      404: { description: 'No such template' },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { templateDetail } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => templateDetail(getContainer(config).templates, principal, getRouterParam(event, 'templateId') ?? ''))
})
