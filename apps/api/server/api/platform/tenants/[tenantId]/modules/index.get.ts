defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'getTenantModules',
    summary: "A business's modules",
    description: 'Platform staff only (any staff role with a verified second factor). Every module of the catalog, whether it is on for this business and why.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: { description: 'Modules by key', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/TenantModule' } } } } },
      401: { description: 'No valid session' },
      403: { description: 'Not platform staff, or staff without a verified second factor' },
      404: { description: 'No such tenant' },
    },
  },
})

import { getContainer } from '../../../../../utils/container'
import { tenantModules } from '../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => tenantModules(getContainer(config).modules, principal, getRouterParam(event, 'tenantId') ?? ''))
})
