defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'createTemplate',
    summary: 'Create a vertical template',
    description:
      'Superadmin only, with a verified second factor. Creates a template at version 1. `key`: the business type, 2 to 40 lower case letters, digits or dashes, unique. `name`: 1 to 100 characters. Its modules must be in the module catalog.',
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', required: ['key', 'name', 'content'], properties: { key: { type: 'string' }, name: { type: 'string' }, content: { $ref: '#/components/schemas/TemplateContent' } } },
        },
      },
    },
    responses: {
      201: { description: 'The template', content: { 'application/json': { schema: { $ref: '#/components/schemas/Template' } } } },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      409: { description: '`template_key_taken`: another template has this key' },
    },
  },
})

import { CreateTemplateRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { createTemplate } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, CreateTemplateRequestSchema.parse)
  const created = await asHttpAsync(() => createTemplate(getContainer(config).templates, principal, body))
  setResponseStatus(event, 201)
  return created
})
