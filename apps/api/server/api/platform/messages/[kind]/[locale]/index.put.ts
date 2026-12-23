defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'updateDefaultMessage',
    summary: 'Change a default message',
    description:
      'Superadmin only, with a verified second factor. Replaces the default for one kind and language. It reaches every business that has not worded that message itself or through its template. Only the variables {cliente}, {servicio}, {fecha}, {hora}, {profesional} and {link_gestion} are accepted. Every change is audited.',
    security: [{ sessionCookie: [] }],
    parameters: [
      { in: 'path', name: 'kind', required: true, schema: { type: 'string', enum: ['confirmation', 'reminder', 'cancellation', 'rescheduled'] } },
      { in: 'path', name: 'locale', required: true, schema: { type: 'string', enum: ['es', 'en'] } },
    ],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['subject', 'body'], properties: { subject: { type: 'string' }, body: { type: 'string' } } } } },
    },
    responses: {
      200: { description: 'The message', content: { 'application/json': { schema: { $ref: '#/components/schemas/DefaultMessage' } } } },
      400: { description: 'Unknown kind or language, or an invalid text; the message names the field' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
    },
  },
})

import { UpdateDefaultMessageRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../../utils/container'
import { updateDefaultMessage } from '../../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, UpdateDefaultMessageRequestSchema.parse)
  const kind = getRouterParam(event, 'kind') ?? ''
  return asHttpAsync(() => updateDefaultMessage(getContainer(config).defaultMessages, principal, kind, getRouterParam(event, 'locale') ?? '', body))
})
