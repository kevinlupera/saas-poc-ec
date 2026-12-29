defineRouteMeta({
  openAPI: {
    tags: ['services'],
    operationId: 'listServices',
    summary: "This business's services",
    description:
      "Requires `agenda:own`, `agenda:all` or `business:settings` inside the tenant (any member, or a key with one of those scopes). Every service with its price, buffers and whether it is hidden, sorted by name; archived ones only with `archived=true` (NA-06). For the business itself: buffers and hidden services are never for clients.",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }, { in: 'query', name: 'archived', required: false, description: '`true` to include archived services', schema: { type: 'boolean' } }],
    responses: {
      200: {
        description: 'The services',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['services'],
              properties: {
                services: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['id', 'name', 'description', 'category', 'durationMin', 'bufferBeforeMin', 'bufferAfterMin', 'price', 'hidden', 'archivedAt'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      description: { type: 'string', nullable: true },
                      category: { type: 'string', nullable: true },
                      durationMin: { type: 'integer' },
                      bufferBeforeMin: { type: 'integer' },
                      bufferAfterMin: { type: 'integer' },
                      price: {
                        type: 'object',
                        nullable: true,
                        description: 'Null when not set',
                        required: ['kind', 'amountCents'],
                        properties: { kind: { type: 'string', enum: ['fixed', 'from', 'free'] }, amountCents: { type: 'integer', nullable: true, description: 'Smallest currency unit; null when free' } },
                      },
                      hidden: { type: 'boolean', description: 'Never offered to clients' },
                      archivedAt: { type: 'string', format: 'date-time', nullable: true, description: 'Set while archived' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      401: { description: 'No valid credentials' },
      403: { description: "Not a member of this tenant, or the action is not allowed. An API key whose business lost the `api-access` module gets `data: { code: 'module_disabled', module, message }` (SA-14)." },
    },
  },
})

import { getContainer } from '../../../../utils/container'
import { listServices } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listServices(getContainer(config).services, principal, tenantId, getQuery(event).archived === 'true'))
})
