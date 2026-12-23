defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'createProvider',
    summary: 'Add a global provider',
    description: 'Superadmin only, with a verified second factor (SA-17). The credentials are encrypted before they are stored and never come back.',
    security: [{ sessionCookie: [] }],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ProviderRequest' } } } },
    responses: {
      201: { description: 'Added', content: { 'application/json': { schema: { $ref: '#/components/schemas/Provider' } } } },
      400: { description: 'An unknown kind, or a missing or unknown field; the message names it' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
    },
  },
})

import { ProviderRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { createProvider } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, ProviderRequestSchema.parse)
  const created = await asHttpAsync(() => createProvider(getContainer(config).providers, principal, body))
  setResponseStatus(event, 201)
  return created
})
