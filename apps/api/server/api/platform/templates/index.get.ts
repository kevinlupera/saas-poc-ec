defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listTemplates',
    summary: 'List vertical templates',
    description:
      'Platform staff only (any staff role with a verified second factor). Every vertical template (SA-13) with its current version and how many businesses were created from it or from an older version (they keep theirs).',
    security: [{ sessionCookie: [] }],
    responses: {
      200: { description: 'Templates by key', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Template' } } } } },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          TemplateContent: {
            type: 'object',
            description: 'The starting configuration of a type of business. The business can change everything afterwards.',
            required: ['terminology', 'services', 'fields', 'policies', 'modules', 'messages'],
            properties: {
              terminology: {
                type: 'object',
                description: 'professional, client, appointment and service, each `{ singular, plural }` (1 to 40 characters)',
                additionalProperties: { type: 'object', properties: { singular: { type: 'string' }, plural: { type: 'string' } } },
              },
              services: {
                type: 'array',
                description: 'Sample services, at most 30',
                items: {
                  type: 'object',
                  required: ['name', 'durationMin'],
                  properties: { name: { type: 'string' }, durationMin: { type: 'integer', description: '5 to 1440' }, priceCents: { type: 'integer', nullable: true } },
                },
              },
              fields: {
                type: 'array',
                description: 'Custom fields, at most 30, with unique keys',
                items: {
                  type: 'object',
                  required: ['key', 'label', 'entity', 'type', 'required'],
                  properties: {
                    key: { type: 'string' },
                    label: { type: 'string' },
                    entity: { type: 'string', enum: ['client', 'service', 'appointment'] },
                    type: { type: 'string', enum: ['text', 'number', 'date', 'list', 'file', 'consent'] },
                    required: { type: 'boolean' },
                    options: { type: 'array', items: { type: 'string' }, description: 'Choices of a list field' },
                  },
                },
              },
              policies: {
                type: 'object',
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
              modules: { type: 'array', items: { type: 'string' }, description: 'Module keys of the catalog' },
              messages: {
                type: 'object',
                description: 'Wording for confirmation, reminder, cancellation or rescheduled; the rest use the platform defaults',
                additionalProperties: { type: 'string' },
              },
            },
          },
          Template: {
            type: 'object',
            required: ['id', 'key', 'name', 'current', 'businesses'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              key: { type: 'string', description: 'The business type, e.g. barberia' },
              name: { type: 'string' },
              current: {
                type: 'object',
                required: ['id', 'version', 'content', 'createdAt'],
                properties: {
                  id: { type: 'string', format: 'uuid' },
                  version: { type: 'integer' },
                  content: { $ref: '#/components/schemas/TemplateContent' },
                  createdAt: { type: 'string', format: 'date-time' },
                },
              },
              businesses: { type: 'object', properties: { current: { type: 'integer' }, outdated: { type: 'integer' } } },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listTemplates } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listTemplates(getContainer(config).templates, principal))
})
