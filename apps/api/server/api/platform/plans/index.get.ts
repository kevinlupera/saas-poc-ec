defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listPlans',
    summary: 'List plans',
    description:
      'Platform staff only (any staff role with a verified second factor). Every plan with its current version (price and limits; null limit = unlimited) and how many tenants are on the current version or on an older one.',
    security: [{ sessionCookie: [] }],
    responses: {
      200: {
        description: 'Plans by currency, then price (cheapest first within a currency)',
        content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Plan' } } } },
      },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
    },
    $global: {
      components: {
        schemas: {
          PlanTerms: {
            type: 'object',
            required: ['priceCents', 'currency', 'maxProfessionals', 'maxLocations', 'maxBookingsPerMonth', 'whatsappCredits', 'smsCredits', 'modules'],
            properties: {
              priceCents: { type: 'integer', description: 'Monthly price in the smallest currency unit, 0 or more' },
              currency: { type: 'string', description: 'ISO 4217 code, e.g. USD' },
              maxProfessionals: { type: 'integer', nullable: true, description: 'null = unlimited' },
              maxLocations: { type: 'integer', nullable: true, description: 'null = unlimited' },
              maxBookingsPerMonth: {
                type: 'integer',
                nullable: true,
                description: "Appointments created per calendar month in the time zone of the tenant's first location, cancelled ones included. null = unlimited",
              },
              whatsappCredits: { type: 'integer' },
              smsCredits: { type: 'integer' },
              modules: { type: 'array', items: { type: 'string' }, description: 'Module keys: lower case letters, digits and dashes' },
            },
          },
          PlanVersion: {
            type: 'object',
            description: 'PlanTerms plus the version id, number and publication time',
            required: ['id', 'version', 'createdAt', 'priceCents', 'currency', 'maxProfessionals', 'maxLocations', 'maxBookingsPerMonth', 'whatsappCredits', 'smsCredits', 'modules'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              version: { type: 'integer' },
              createdAt: { type: 'string', format: 'date-time' },
              priceCents: { type: 'integer' },
              currency: { type: 'string' },
              maxProfessionals: { type: 'integer', nullable: true },
              maxLocations: { type: 'integer', nullable: true },
              maxBookingsPerMonth: { type: 'integer', nullable: true },
              whatsappCredits: { type: 'integer' },
              smsCredits: { type: 'integer' },
              modules: { type: 'array', items: { type: 'string' } },
            },
          },
          Plan: {
            type: 'object',
            required: ['id', 'code', 'name', 'current', 'subscribers'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              code: { type: 'string' },
              name: { type: 'string' },
              current: {
                $ref: '#/components/schemas/PlanVersion',
              },
              subscribers: {
                type: 'object',
                required: ['current', 'outdated'],
                properties: { current: { type: 'integer' }, outdated: { type: 'integer', description: 'Tenants on an older version, kept until migrated' } },
              },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listPlans } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listPlans(getContainer(config).plans, principal))
})
