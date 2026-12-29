defineRouteMeta({
  openAPI: {
    tags: ['onboarding'],
    operationId: 'changeBusinessTemplate',
    summary: "Change this business's type",
    description:
      "Requires the `business:settings` action inside the tenant (owner, admin, or a key with that scope), and only before the first appointment (NA-01). Replaces the terminology, fields and policies with those of the chosen type, and the sample services still as the earlier type left them; services the business added or edited stay. Sending the type the business already has changes nothing, even when that type has a newer version.",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['templateKey'], properties: { templateKey: { type: 'string', description: 'From `GET /api/business-types`' } } } } },
    },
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
      400: { description: 'Invalid body' },
      401: { description: 'No valid credentials' },
      403: { description: "Not a member of this tenant, or the action is not allowed. An API key whose business lost the `api-access` module gets `data: { code: 'module_disabled', module, message }` (SA-14)." },
      404: { description: 'No such business type' },
      409: { description: '`has_appointments`: the business already has an appointment (cancelled ones count)' },
      423: {
        description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated',
        content: {
          'application/json': {
            schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } },
          },
        },
      },
    },
  },
})

import { TenantSuspendedError } from '@saas/core'
import { ChangeTemplateRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { changeBusinessTemplate, tenantSuspended } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, ChangeTemplateRequestSchema.parse)
  try {
    return await asHttpAsync(() => changeBusinessTemplate(getContainer(config).onboarding, principal, tenantId, body))
  } catch (e) {
    // The tenant is suspended (SA-03): read-only until staff reactivate it.
    if (!(e instanceof TenantSuspendedError)) throw e
    setResponseStatus(event, 423)
    return tenantSuspended(e)
  }
})
