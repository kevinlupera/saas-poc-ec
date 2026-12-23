defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'listTenantPayments',
    summary: 'Payments a tenant made to the platform',
    description:
      "Platform staff only (any staff role with a verified second factor). The 50 latest subscription payments recorded by staff, newest first, voided ones included. Finanzas and superadmin get `visibility: full`. Soporte gets `masked`: `reference`, `payerName`, `note` and the void reason are null, and `referenceLast4` is the only hint (null for a reference under 8 characters). Not the payments the tenant takes from its own clients.",
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: {
        description: 'The payments',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['visibility', 'items'],
              properties: { visibility: { type: 'string', enum: ['masked', 'full'] }, items: { type: 'array', items: { $ref: '#/components/schemas/SubscriptionPayment' } } },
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
          SubscriptionPayment: {
            type: 'object',
            required: ['id', 'amountCents', 'currency', 'method', 'paidOn', 'referenceLast4', 'reference', 'payerName', 'note', 'recordedAt', 'recordedBy', 'voided'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              amountCents: { type: 'integer', description: "In the currency's smallest unit" },
              currency: { type: 'string', description: 'ISO 4217' },
              method: { type: 'string', enum: ['transfer', 'cash', 'card'] },
              paidOn: { type: 'string', format: 'date' },
              referenceLast4: { type: 'string', nullable: true },
              reference: { type: 'string', nullable: true, description: 'Null when masked' },
              payerName: { type: 'string', nullable: true, description: 'Null when masked' },
              note: { type: 'string', nullable: true, description: 'Null when masked' },
              recordedAt: { type: 'string', format: 'date-time' },
              recordedBy: { type: 'string', description: "The staff member's email" },
              voided: {
                type: 'object',
                nullable: true,
                description: 'Set when it was recorded by mistake: it does not count',
                properties: { at: { type: 'string', format: 'date-time' }, by: { type: 'string' }, reason: { type: 'string', nullable: true, description: 'Null when masked' } },
              },
            },
          },
        },
      },
    },
  },
})

import { getContainer } from '../../../../../utils/container'
import { listPayments } from '../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listPayments(getContainer(config).payments, principal, tenantId))
})
