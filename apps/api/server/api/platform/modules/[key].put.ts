defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'updateModule',
    summary: 'Change a module',
    description:
      'Superadmin only, with a verified second factor. Renames a module or moves it between `general` (by plan), `beta` (only businesses given access) and `disabled` (off for everyone, at once). Send only the fields that change: a missing one keeps the stored value, so a form opened earlier never undoes a change made meanwhile.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'key', required: true, schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: { name: { type: 'string' }, description: { type: 'string' }, stage: { type: 'string', enum: ['general', 'beta', 'disabled'] } },
          },
        },
      },
    },
    responses: {
      200: { description: 'The module', content: { 'application/json': { schema: { $ref: '#/components/schemas/Module' } } } },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such module' },
    },
  },
})

import { UpdateModuleRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { updateModule } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, UpdateModuleRequestSchema.parse)
  return asHttpAsync(() => updateModule(getContainer(config).modules, principal, getRouterParam(event, 'key') ?? '', body))
})
