defineRouteMeta({
  openAPI: {
    tags: ['services'],
    operationId: 'createService',
    summary: "Create a service",
    description:
      "Requires the `business:settings` action inside the tenant (owner, admin, or a key with that scope). Buffers default to 0; the service starts active, and visible unless `hidden` (NA-06).",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['name', 'durationMin'],
            properties: {
              name: { type: 'string', description: '1 to 100 characters' },
              description: { type: 'string', nullable: true, description: 'Up to 1000 characters' },
              category: { type: 'string', nullable: true, description: 'Free text, up to 50 characters' },
              durationMin: { type: 'integer', description: '5 to 1440 minutes' },
              bufferBeforeMin: { type: 'integer', description: '0 to 240 minutes the professional stays busy before' },
              bufferAfterMin: { type: 'integer', description: '0 to 240 minutes the professional stays busy after' },
              price: {
                type: 'object',
                nullable: true,
                description: '`fixed` or `from` (a starting price) with `amountCents`; `free` without it; null: not set',
                required: ['kind'],
                properties: { kind: { type: 'string', enum: ['fixed', 'from', 'free'] }, amountCents: { type: 'integer', nullable: true, description: 'Smallest currency unit, 0 or more' } },
              },
              hidden: { type: 'boolean', description: 'Only the business can book it' },
            },
          },
        },
      },
    },
    responses: {
      201: {
        description: 'Created',
        content: {
          'application/json': {
            schema: {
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
      400: { description: 'A field is missing or malformed; the message names it' },
      401: { description: 'No valid credentials' },
      403: { description: "Not a member of this tenant, or the action is not allowed. An API key whose business lost the `api-access` module gets `data: { code: 'module_disabled', module, message }` (SA-14)." },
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
import { CreateServiceRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { createService, tenantSuspended } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, CreateServiceRequestSchema.parse)
  try {
    const created = await asHttpAsync(() => createService(getContainer(config).services, principal, tenantId, body))
    setResponseStatus(event, 201)
    return created
  } catch (e) {
    // The tenant is suspended (SA-03): read-only until staff reactivate it.
    if (!(e instanceof TenantSuspendedError)) throw e
    setResponseStatus(event, 423)
    return tenantSuspended(e)
  }
})
