defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'reactivateTenant',
    summary: 'Reactivate a suspended tenant',
    description:
      'Superadmin only, with a verified second factor. Lifts a suspension: the tenant can write again. Recorded with who, when and why (`reason`: 1 to 500 characters).',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } } } },
    },
    responses: {
      200: {
        description: 'Done',
        content: {
          'application/json': {
            schema: { type: 'object', required: ['tenantId', 'status'], properties: { tenantId: { type: 'string' }, status: { type: 'string', enum: ['reactivated'] } } },
          },
        },
      },
      400: { description: 'Missing or too long reason' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such tenant' },
      409: { description: '`not_suspended`' },
    },
  },
})

import { TenantStatusChangeRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { reactivateTenant } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, TenantStatusChangeRequestSchema.parse)
  return asHttpAsync(() => reactivateTenant(getContainer(config).tenants, principal, tenantId, body))
})
