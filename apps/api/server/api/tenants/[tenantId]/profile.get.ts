defineRouteMeta({
  openAPI: {
    tags: ['onboarding'],
    operationId: 'getBusinessProfile',
    summary: "This business's configuration",
    description: "Requires the `agenda:own` action inside the tenant (any member, or a key with that scope). The business's own terminology, fields, policies and services, first copied from its type's template (NA-01).",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: {
        description: 'The business configuration',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['tenantId', 'name', 'slug', 'templateKey', 'terminology', 'fields', 'policies', 'services', 'canChangeTemplate'],
              properties: {
                tenantId: { type: 'string' },
                name: { type: 'string' },
                slug: { type: 'string' },
                templateKey: { type: 'string', nullable: true, description: 'The business type; null when it never chose one' },
                terminology: {
                  type: 'object',
                  nullable: true,
                  description: 'The words the business uses',
                  required: ['professional', 'client', 'appointment', 'service'],
                  properties: {
                    professional: { type: 'object', required: ['singular', 'plural'], properties: { singular: { type: 'string' }, plural: { type: 'string' } } },
                    client: { type: 'object', required: ['singular', 'plural'], properties: { singular: { type: 'string' }, plural: { type: 'string' } } },
                    appointment: { type: 'object', required: ['singular', 'plural'], properties: { singular: { type: 'string' }, plural: { type: 'string' } } },
                    service: { type: 'object', required: ['singular', 'plural'], properties: { singular: { type: 'string' }, plural: { type: 'string' } } },
                  },
                },
                fields: {
                  type: 'array',
                  description: 'Extra data the business asks for',
                  items: {
                    type: 'object',
                    required: ['key', 'label', 'entity', 'type', 'required'],
                    properties: {
                      key: { type: 'string' },
                      label: { type: 'string' },
                      entity: { type: 'string', enum: ['client', 'service', 'appointment'] },
                      type: { type: 'string', enum: ['text', 'number', 'date', 'list', 'file', 'consent'] },
                      required: { type: 'boolean' },
                      options: { type: 'array', items: { type: 'string' } },
                    },
                  },
                },
                policies: {
                  type: 'object',
                  nullable: true,
                  description: 'Booking rules',
                  required: ['minNoticeMin', 'maxAdvanceDays', 'slotIntervalMin', 'manualApproval', 'cancellationNoticeHours', 'noShowAfterMin', 'reminderHoursBefore'],
                  properties: {
                    minNoticeMin: { type: 'integer' },
                    maxAdvanceDays: { type: 'integer' },
                    slotIntervalMin: { type: 'integer' },
                    manualApproval: { type: 'boolean' },
                    cancellationNoticeHours: { type: 'integer' },
                    noShowAfterMin: { type: 'integer' },
                    reminderHoursBefore: { type: 'array', items: { type: 'integer' } },
                  },
                },
                services: {
                  type: 'array',
                  items: { type: 'object', required: ['id', 'name', 'durationMin', 'hidden'], properties: { id: { type: 'string' }, name: { type: 'string' }, durationMin: { type: 'integer' }, hidden: { type: 'boolean', description: 'Never offered to clients (NA-06)' } } },
                },
                canChangeTemplate: { type: 'boolean', description: 'False once the business has any appointment, cancelled ones included' },
              },
            },
          },
        },
      },
      401: { description: 'No valid credentials' },
      403: { description: "Not a member of this tenant, or the action is not allowed. An API key whose business lost the `api-access` module gets `data: { code: 'module_disabled', module, message }` (SA-14)." },
      404: { description: 'The business no longer exists' },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { businessProfile } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => businessProfile(getContainer(config).onboarding, principal, tenantId))
})
