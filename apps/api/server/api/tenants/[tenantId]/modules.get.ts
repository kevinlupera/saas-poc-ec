defineRouteMeta({
  openAPI: {
    tags: ['tenants'],
    operationId: 'getEnabledModules',
    summary: "This business's enabled modules",
    description:
      "Requires the `agenda:own` action inside the tenant (any member, or a key with that scope). The keys of the modules that are on for the business (SA-14): its panel and agents hide or skip the rest, and their endpoints answer 403 `module_disabled`.",
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: {
        description: 'Enabled module keys, sorted',
        content: {
          'application/json': {
            schema: { type: 'object', required: ['tenantId', 'modules'], properties: { tenantId: { type: 'string' }, modules: { type: 'array', items: { type: 'string' } } } },
          },
        },
      },
      401: { description: 'No valid credentials' },
      403: { description: 'Not a member of this tenant, or the action is not allowed. An API key whose business lost the `api-access` module gets `data: { code: \'module_disabled\', module, message }` (SA-14).' },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { enabledModules } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

/** The modules this business has on, so its panel shows only those (SA-14). */
export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => enabledModules(getContainer(config).modules, principal, tenantId))
})
