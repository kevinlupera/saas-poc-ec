defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'voidTenantPayment',
    summary: 'Void a payment recorded by mistake',
    description:
      'Finanzas and superadmin only, with a verified second factor. The payment stays in the list, marked with who voided it, when and why (`reason`: 1 to 500 characters), and cannot be restored. Its reference can be recorded again. No money moves: this is not a refund.',
    security: [{ sessionCookie: [] }],
    parameters: [
      { in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } },
      { in: 'path', name: 'paymentId', required: true, description: 'Payment id', schema: { type: 'string' } },
    ],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } } } },
    },
    responses: {
      200: { description: 'Voided', content: { 'application/json': { schema: { $ref: '#/components/schemas/SubscriptionPayment' } } } },
      400: { description: 'Missing or too long reason' },
      401: { description: 'No valid session' },
      403: { description: 'Not finanzas or superadmin, or no verified second factor' },
      404: { description: 'No such payment in this tenant' },
      409: { description: '`payment_already_voided`' },
    },
  },
})

import { VoidPaymentRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../../../utils/container'
import { voidPayment } from '../../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  const paymentId = getRouterParam(event, 'paymentId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, VoidPaymentRequestSchema.parse)
  return asHttpAsync(() => voidPayment(getContainer(config).payments, principal, tenantId, paymentId, body))
})
