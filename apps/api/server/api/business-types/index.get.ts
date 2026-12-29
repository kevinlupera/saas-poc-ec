defineRouteMeta({
  openAPI: {
    tags: ['onboarding'],
    operationId: 'listBusinessTypes',
    summary: 'Business types to choose from',
    description:
      "Any signed-in user, not an API key (NA-01). Each business type is a vertical template at its current version, with what it preloads: terminology, sample services, fields and policies. Pass its `key` as `templateKey` to `POST /api/tenants`.",
    security: [{ sessionCookie: [] }],
    responses: {
      200: {
        description: 'The business types, by name',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['types'],
              properties: {
                types: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['key', 'name', 'terminology', 'services', 'fields', 'policies'],
                    properties: {
                      key: { type: 'string' },
                      name: { type: 'string' },
                      terminology: {
                        type: 'object',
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
                        items: {
                          type: 'object',
                          required: ['name', 'durationMin', 'priceCents'],
                          properties: { name: { type: 'string' }, durationMin: { type: 'integer' }, priceCents: { type: 'integer', nullable: true } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      401: { description: 'No valid session' },
      403: { description: 'An API key: it belongs to a business and cannot register another' },
    },
  },
})

import { getContainer } from '../../utils/container'
import { businessTypes } from '../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => businessTypes(getContainer(config).onboarding, principal))
})
