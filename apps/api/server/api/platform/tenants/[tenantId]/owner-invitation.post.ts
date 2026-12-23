defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    operationId: 'resendOwnerInvitation',
    summary: "Email the business's owner again",
    description:
      'Superadmin only, with a verified second factor (SA-05). For an owner whose email did not arrive: the first owner gets a new link to set a password (valid 7 days), or, with a password already, an email to sign in.',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: {
        description: 'Done; `email` is `sent`, `failed` (try again) or `uncertain` (the mail service did not confirm it: it may still arrive)',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['ownerEmail', 'ownerHasPassword', 'email'],
              properties: {
                ownerEmail: { type: 'string' },
                ownerHasPassword: { type: 'boolean' },
                email: {
                  type: 'string',
                  enum: ['sent', 'failed', 'uncertain'],
                  description:
                    '`failed`: the email did not go (the link could not be made, or the mail service could not be reached or refused it); try again. `uncertain`: the mail service did not confirm it, so it may still arrive; for an owner with no password a new email voids the earlier link, so ask the owner before sending it again',
                },
              },
            },
          },
        },
      },
      401: { description: 'No valid session' },
      403: { description: 'Not a superadmin, or no verified second factor' },
      404: { description: 'No such tenant' },
      409: { description: '`no_owner`: the business has no owner' },
    },
  },
})

import { getContainer } from '../../../../utils/container'
import { resendOwnerInvitation } from '../../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => resendOwnerInvitation(getContainer(config).businesses, principal, tenantId))
})
