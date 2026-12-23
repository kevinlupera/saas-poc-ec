defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'updateProvider',
    summary: 'Change a global provider',
    description:
      'Superadmin only, with a verified second factor (SA-17). Its name, settings, order or whether it is on; without `secrets` the stored credentials are kept, except that a change of kind or of where they are sent (smtp host or port, s3 endpoint) needs them again. Every change is recorded, never with a credential.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'providerId', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ProviderRequest' } } } },
    responses: {
      200: { description: 'As stored', content: { 'application/json': { schema: { $ref: '#/components/schemas/Provider' } } } },
      400: { description: 'A missing or unknown field, or a new kind or a new server (smtp host or port, s3 endpoint) without credentials' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such provider' },
    },
  },
})

import { ProviderRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { updateProvider } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, ProviderRequestSchema.parse)
  return asHttpAsync(() => updateProvider(getContainer(config).providers, principal, getRouterParam(event, 'providerId') ?? '', body))
})
