defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'recordTenantPayment',
    summary: 'Record a payment a tenant made to the platform',
    description:
      'Finanzas and superadmin only, with a verified second factor. Records a payment received outside the platform; it does not change the plan or the status of the tenant. `amountCents` is a whole number over 0, `paidOn` is not in the future, `reference` (1 to 100 characters, never a card number) is required unless `method` is `cash`, `payerName` has at most 200 characters and `note` 500. A payment is never edited: void it and record it again.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['amountCents', 'currency', 'method', 'paidOn'],
            properties: {
              amountCents: { type: 'integer' },
              currency: { type: 'string', description: 'ISO 4217, e.g. USD' },
              method: { type: 'string', enum: ['transfer', 'cash', 'card'] },
              paidOn: { type: 'string', format: 'date' },
              reference: { type: 'string', nullable: true },
              payerName: { type: 'string', nullable: true },
              note: { type: 'string', nullable: true },
            },
          },
        },
      },
    },
    responses: {
      201: { description: 'Recorded', content: { 'application/json': { schema: { $ref: '#/components/schemas/SubscriptionPayment' } } } },
      400: { description: 'A missing or invalid field; the message names it' },
      401: { description: 'No valid session' },
      403: { description: 'Not finanzas or superadmin, or no verified second factor' },
      404: { description: 'No such tenant' },
      409: { description: '`payment_reference_taken`: the tenant already has a payment with this method and reference that is not voided' },
    },
  },
})

import { RecordPaymentRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../../utils/container'
import { recordPayment } from '../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, RecordPaymentRequestSchema.parse)
  const recorded = await asHttpAsync(() => recordPayment(getContainer(config).payments, principal, tenantId, body))
  setResponseStatus(event, 201)
  return recorded
})
