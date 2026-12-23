defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'setTenantModule',
    summary: 'Turn a module on or off for one business',
    description:
      'Superadmin only, with a verified second factor. `enabled: true` turns the module on for this business (beta access, or a module its plan does not list); `false` turns it off; `null` follows its stage and plan again. A `disabled` module stays off whatever this says. Recorded with who, when and why (`reason`: 1 to 500 characters).',
    security: [{ sessionCookie: [] }],
    parameters: [
      { in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } },
      { in: 'path', name: 'key', required: true, description: 'Module key', schema: { type: 'string' } },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', required: ['enabled', 'reason'], properties: { enabled: { type: 'boolean', nullable: true }, reason: { type: 'string' } } },
        },
      },
    },
    responses: {
      200: {
        description: "The business's modules after the change",
        content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/TenantModule' } } } },
      },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such tenant or module' },
    },
  },
})

import { SetTenantModuleRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../../utils/container'
import { setTenantModule } from '../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, SetTenantModuleRequestSchema.parse)
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  return asHttpAsync(() => setTenantModule(getContainer(config).modules, principal, tenantId, getRouterParam(event, 'key') ?? '', body))
})
