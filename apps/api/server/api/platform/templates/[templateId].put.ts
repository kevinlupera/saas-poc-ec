defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'publishTemplateVersion',
    summary: 'Publish a new version of a vertical template',
    description:
      'Superadmin only, with a verified second factor. Publishes the content (and name) as the next version. Businesses already created keep the version they were created from: a new version never changes them.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'templateId', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', required: ['name', 'content'], properties: { name: { type: 'string' }, content: { $ref: '#/components/schemas/TemplateContent' } } },
        },
      },
    },
    responses: {
      200: { description: 'The template with its new current version', content: { 'application/json': { schema: { $ref: '#/components/schemas/Template' } } } },
      400: { description: 'Invalid body; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such template' },
    },
  },
})

import { PublishTemplateVersionRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { publishTemplateVersion } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, PublishTemplateVersionRequestSchema.parse)
  return asHttpAsync(() => publishTemplateVersion(getContainer(config).templates, principal, getRouterParam(event, 'templateId') ?? '', body))
})
