defineRouteMeta({
  openAPI: {
    tags: ['schedule'],
    operationId: 'setOpeningHours',
    summary: "Set the opening hours",
    description:
      "Requires the `business:settings` action inside the tenant (owner, admin, or a key with that scope). Replaces the whole week; no blocks means closed. Blocks that touch are joined. Refused while an active professional works outside the new hours. Creates the first location when there is none. Appointments already booked stay (NA-14).",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['blocks'], properties: { blocks: { type: 'array', items: { type: 'object', required: ['weekday', 'start', 'end'], properties: { weekday: { type: 'integer', description: '0 = Sunday ... 6 = Saturday' }, start: { type: 'string', description: 'HH:MM' }, end: { type: 'string', description: 'HH:MM, or 24:00' } } } } } } } },
    },
    responses: {
      200: {
        description: 'The hours after the change',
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
      400: { description: 'A block is malformed or overlaps another; the message names it' },
      401: { description: 'No valid credentials' },
      402: { description: '`plan_limit_reached`: the business has no location yet and its plan allows none' },
      403: { description: "Not a member of this tenant, or the action is not allowed. An API key whose business lost the `api-access` module gets `data: { code: 'module_disabled', module, message }` (SA-14)." },
      409: { description: '`professionals_outside`: `data.professionals` names who works outside these hours and on which weekdays; change their hours first' },
      423: { description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated', content: { 'application/json': { schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } } } } },
    },
  },
})

import { SetScheduleRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { setOpeningHours } from '../../../utils/endpoints'
import { asTenantWrite, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, SetScheduleRequestSchema.parse)
  return asTenantWrite(event, () => setOpeningHours(getContainer(config).schedules, principal, tenantId, body))
})
