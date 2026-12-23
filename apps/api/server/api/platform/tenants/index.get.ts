defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listTenants',
    summary: 'List tenants',
    description:
      'Platform staff only (any staff role with a verified second factor). Tenants newest first, with plan, status, business type (vertical), sign-up date and first owner email. Filters combine. `status`: trial, active, past_due (moroso) or suspended; suspension wins over the subscription, and a tenant without a plan reads as active. `plan`: a plan id, or `none`. `query`: up to 100 characters, matched case-insensitively anywhere in the name, the slug or any owner email. `page` from 1; `pageSize` 1 to 100 (default 25).',
    security: [{ sessionCookie: [] }],
    parameters: [
      { in: 'query', name: 'status', required: false, schema: { type: 'string', enum: ['trial', 'active', 'past_due', 'suspended'] } },
      { in: 'query', name: 'plan', required: false, description: 'Plan id, or `none`', schema: { type: 'string' } },
      { in: 'query', name: 'vertical', required: false, schema: { type: 'string' } },
      { in: 'query', name: 'query', required: false, schema: { type: 'string' } },
      { in: 'query', name: 'page', required: false, schema: { type: 'integer' } },
      { in: 'query', name: 'pageSize', required: false, schema: { type: 'integer' } },
    ],
    responses: {
      200: {
        description: 'One page of tenants',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['items', 'page', 'pageSize', 'total', 'verticals'],
              properties: {
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['id', 'name', 'slug', 'createdAt', 'status', 'vertical', 'ownerEmail', 'plan'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      slug: { type: 'string' },
                      createdAt: { type: 'string', format: 'date-time' },
                      status: { type: 'string', enum: ['trial', 'active', 'past_due', 'suspended'] },
                      vertical: { type: 'string', nullable: true },
                      ownerEmail: { type: 'string', nullable: true },
                      plan: { $ref: '#/components/schemas/TenantPlan' },
                    },
                  },
                },
                page: { type: 'integer' },
                pageSize: { type: 'integer' },
                total: { type: 'integer', description: 'Tenants matching the filters, on every page' },
                verticals: { type: 'array', items: { type: 'string' }, description: 'Business types in use, for the filter' },
              },
            },
          },
        },
      },
      400: { description: 'Invalid filter; the message names it' },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          TenantPlan: {
            type: 'object',
            nullable: true,
            description: 'The plan version the tenant is on; null without a plan (no limits apply)',
            required: ['id', 'code', 'name', 'version', 'outdated'],
            properties: {
              id: { type: 'string' },
              code: { type: 'string' },
              name: { type: 'string' },
              version: { type: 'integer' },
              outdated: { type: 'boolean', description: 'On an older version than the plan current one' },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listTenants } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listTenants(getContainer(config).tenants, principal, getQuery(event)))
})
