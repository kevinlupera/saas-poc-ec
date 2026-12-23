defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'createTenant',
    summary: 'Create a business (assisted)',
    description:
      "Superadmin only, with a verified second factor (SA-05). Creates the business from a vertical template's current version (`templateKey`; its sample services are copied into the business's catalog) and on a plan, or on that plan as its one trial (`trial`, for the trial policy's days). The owner is the account with `ownerEmail`, or a new one: a new owner gets an email with a link to set a password (valid 7 days), an existing one an email to sign in. `slug`: 3 to 50 lowercase letters, digits or hyphens. `reason` (1 to 450 characters) goes to the plan history.",
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['name', 'slug', 'ownerEmail', 'ownerName', 'templateKey', 'planId', 'reason'],
            properties: {
              name: { type: 'string' },
              slug: { type: 'string' },
              ownerEmail: { type: 'string', format: 'email' },
              ownerName: { type: 'string' },
              templateKey: { type: 'string' },
              planId: { type: 'string' },
              trial: { type: 'boolean', default: false },
              reason: { type: 'string' },
            },
          },
        },
      },
    },
    responses: {
      201: {
        description: 'Created; `email` says what became of the owner\'s email',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['tenantId', 'ownerEmail', 'ownerHasPassword', 'email'],
              properties: {
                tenantId: { type: 'string' },
                ownerEmail: { type: 'string' },
                ownerHasPassword: { type: 'boolean', description: 'True when the owner already had a password: they got an email to sign in, not a link to set one' },
                email: {
                  type: 'string',
                  enum: ['sent', 'failed', 'uncertain'],
                  description:
                    'The business exists either way. `failed`: the email did not go (the link could not be made, or the mail service could not be reached or refused it); send it again with `POST /api/platform/tenants/{tenantId}/owner-invitation`. `uncertain`: the mail service did not confirm it, so it may still arrive (for an owner with no password, a new email voids the earlier link)',
                },
              },
            },
          },
        },
      },
      400: { description: 'A field is missing or malformed; the message names it' },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such plan or template' },
      409: { description: '`slug_taken`, or `owner_unverified`: the email has an account that was never verified (the owner verifies it by signing in, or use another email); nothing is created' },
    },
  },
})

import { CreateBusinessRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { createBusiness } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, CreateBusinessRequestSchema.parse)
  const created = await asHttpAsync(() => createBusiness(getContainer(config).businesses, principal, body))
  setResponseStatus(event, 201)
  return created
})
