defineRouteMeta({
  openAPI: {
    tags: ['schedule'],
    operationId: 'getSchedule',
    summary: "Weekly hours of the business and its professionals",
    description:
      "Requires `agenda:all` or `business:settings` (every professional), or `agenda:own` (only the caller's own hours; an API key has none) inside the tenant. Local times of the business's location. Working hours, not free times (NA-14).",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: {
        description: 'The hours',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['timeZone', 'blocks', 'professionals'],
              properties: {
                timeZone: { type: 'string', nullable: true, description: 'IANA zone of the times; null while the business has no location' },
                blocks: { type: 'array', items: { type: 'object', required: ['weekday', 'start', 'end'], properties: { weekday: { type: 'integer', description: '0 = Sunday ... 6 = Saturday' }, start: { type: 'string', description: 'HH:MM' }, end: { type: 'string', description: 'HH:MM, or 24:00' } } } },
                professionals: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['id', 'name', 'blocks'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      blocks: { type: 'array', items: { type: 'object', required: ['weekday', 'start', 'end'], properties: { weekday: { type: 'integer', description: '0 = Sunday ... 6 = Saturday' }, start: { type: 'string', description: 'HH:MM' }, end: { type: 'string', description: 'HH:MM, or 24:00' } } } },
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

import { getContainer } from '../../../utils/container'
import { getSchedule } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => getSchedule(getContainer(config).schedules, principal, tenantId))
})
