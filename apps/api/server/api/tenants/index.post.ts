defineRouteMeta({
  openAPI: {
    tags: ['onboarding'],
    operationId: 'registerBusiness',
    summary: 'Register my business',
    description:
      "Any signed-in user, not an API key (NA-01). Creates a business owned by the caller, on the free plan, with the terminology, sample services, fields and policies of the chosen type (`templateKey`, from `GET /api/business-types`) copied into it. It becomes the active business of the calling session, and of the caller's sessions with none or with one they no longer belong to. One per account: staff create further ones. `name`: 1 to 100 characters. `slug`: 3 to 50 lowercase letters, digits or hyphens.",
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['name', 'slug', 'templateKey'],
            properties: { name: { type: 'string' }, slug: { type: 'string' }, templateKey: { type: 'string' } },
          },
        },
      },
    },
    responses: {
      201: {
        description: 'Created',
        content: { 'application/json': { schema: { type: 'object', required: ['tenantId'], properties: { tenantId: { type: 'string' } } } } },
      },
      400: { description: 'A field is missing or malformed; the message names it' },
      401: { description: 'No valid session' },
      403: { description: 'An API key: it belongs to a business and cannot register another' },
      404: { description: 'No such business type' },
      409: { description: '`slug_taken`: another business has the slug. `already_owner`: the caller already owns a business. Nothing is created.' },
    },
  },
})

import { RegisterBusinessRequestSchema } from '@saas/shared'
import { getContainer } from '../../utils/container'
import { registerBusiness } from '../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, RegisterBusinessRequestSchema.parse)
  const created = await asHttpAsync(() => registerBusiness(getContainer(config).onboarding, principal, body))
  event.context.tenantId = created.tenantId
  setResponseStatus(event, 201)
  return created
})
