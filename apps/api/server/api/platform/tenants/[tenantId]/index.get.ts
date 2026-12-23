defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'getTenantDetail',
    summary: 'Tenant detail for support',
    description:
      "Platform staff only (any staff role with a verified second factor). One tenant: plan and status, usage against the plan limits (professionals, locations, appointments created this month; null limit = unlimited), members with their role, last access and the 50 latest plan changes (who, when, why). Usage is counts only. The month is the plan limit's window: the time zone of the tenant's first location (UTC without one). Last access is the latest session activity of any member of the tenant, staff impersonation left out; null when none is left (signing out deletes sessions). A member of several tenants counts in each. Approximate to the day: sessions refresh it at most once a day.",
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: {
        description: 'The tenant',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['id', 'name', 'slug', 'createdAt', 'status', 'vertical', 'ownerEmail', 'plan', 'usage', 'staff', 'lastAccessAt', 'trial', 'statusHistory', 'subscriptionHistory'],
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                slug: { type: 'string' },
                createdAt: { type: 'string', format: 'date-time' },
                status: { type: 'string', enum: ['trial', 'active', 'past_due', 'suspended'] },
                vertical: { type: 'string', nullable: true },
                ownerEmail: { type: 'string', nullable: true },
                plan: { $ref: '#/components/schemas/TenantPlan' },
                usage: {
                  type: 'object',
                  required: ['professionals', 'locations', 'bookingsThisMonth', 'monthStart', 'timeZone'],
                  properties: {
                    professionals: { $ref: '#/components/schemas/UsageAgainstLimit' },
                    locations: { $ref: '#/components/schemas/UsageAgainstLimit' },
                    bookingsThisMonth: { $ref: '#/components/schemas/UsageAgainstLimit' },
                    monthStart: { type: 'string', format: 'date-time' },
                    timeZone: { type: 'string', description: "IANA zone of the month: the tenant's first location's, or UTC" },
                  },
                },
                staff: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['userId', 'name', 'email', 'role', 'joinedAt'],
                    properties: { userId: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, role: { type: 'string' }, joinedAt: { type: 'string', format: 'date-time' } },
                  },
                },
                lastAccessAt: { type: 'string', format: 'date-time', nullable: true },
                trial: {
                  type: 'object',
                  required: ['endsAt', 'used'],
                  description: 'SA-08: when the running trial ends (null when not on trial); `used` once the business has had a trial (one per business)',
                  properties: { endsAt: { type: 'string', format: 'date-time', nullable: true }, used: { type: 'boolean' } },
                },
                statusHistory: {
                  type: 'array',
                  description: 'Suspensions and reactivations, newest first (50 at most)',
                  items: {
                    type: 'object',
                    required: ['at', 'kind', 'actor', 'reason'],
                    properties: {
                      at: { type: 'string', format: 'date-time' },
                      kind: { type: 'string', enum: ['suspended', 'reactivated'] },
                      actor: { type: 'string' },
                      reason: { type: 'string' },
                    },
                  },
                },
                subscriptionHistory: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['at', 'kind', 'from', 'to', 'actor', 'reason'],
                    properties: {
                      at: { type: 'string', format: 'date-time' },
                      kind: { type: 'string', enum: ['assigned', 'migrated'] },
                      from: { type: 'object', nullable: true, properties: { planCode: { type: 'string' }, version: { type: 'integer' } } },
                      to: { type: 'object', properties: { planCode: { type: 'string' }, version: { type: 'integer' } } },
                      actor: { type: 'string', description: "The staff member's email, or the actor id of a system change" },
                      reason: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
      404: { description: 'No such tenant' },
    },
    $global: {
      components: {
        schemas: {
          UsageAgainstLimit: {
            type: 'object',
            required: ['used', 'limit'],
            properties: { used: { type: 'integer' }, limit: { type: 'integer', nullable: true, description: 'null = unlimited or no plan' } },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../../utils/container'
import { tenantDetail } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => tenantDetail(getContainer(config).tenants, principal, tenantId))
})
