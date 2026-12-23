defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'createModule',
    summary: 'Add a module to the catalog',
    description:
      'Superadmin only, with a verified second factor. `key`: 2 to 40 lower case letters, digits or dashes, unique. `name`: 1 to 100 characters. `description`: up to 500. Start a new module as `beta` to give it to businesses one by one.',
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['key', 'name', 'stage'],
            properties: { key: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, stage: { type: 'string', enum: ['general', 'beta', 'disabled'] } },
          },
        },
      },
    },
    responses: {
      201: { description: 'The module', content: { 'application/json': { schema: { $ref: '#/components/schemas/Module' } } } },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      409: { description: '`module_key_taken`: another module has this key' },
    },
  },
})

import { CreateModuleRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { createModule } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, CreateModuleRequestSchema.parse)
  const created = await asHttpAsync(() => createModule(getContainer(config).modules, principal, body))
  setResponseStatus(event, 201)
  return created
})
