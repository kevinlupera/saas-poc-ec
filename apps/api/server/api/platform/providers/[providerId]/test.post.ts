defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'testProvider',
    summary: 'Send a test through a global provider',
    description:
      'Superadmin only, with a verified second factor (SA-17). One real message through this provider, on or off, to `to`: an email address, or for WhatsApp and SMS a number in international format (+593...). The answer says whether the provider took it; a failure names its kind and status, never a credential. Storage has no test send yet (409 `not_testable`).',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'providerId', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['to'], properties: { to: { type: 'string' } } } } } },
    responses: {
      200: {
        description: 'Whether the provider took the test',
        content: { 'application/json': { schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' }, error: { type: 'string' } } } } },
      },
      400: { description: 'A recipient that does not fit the channel' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such provider' },
      409: { description: '`not_testable`: storage' },
    },
  },
})

import { ProviderTestRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { testProvider } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, ProviderTestRequestSchema.parse)
  return asHttpAsync(() => testProvider(getContainer(config).providers, principal, getRouterParam(event, 'providerId') ?? '', body))
})
