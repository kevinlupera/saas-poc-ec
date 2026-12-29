defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'myInvitations',
    summary: 'Invitations waiting for you',
    description:
      "Any signed-in person. Pending invitations to the caller's verified email, in any business. Accepting takes the link in the invitation email, so no id is given (NA-13).",
    security: [{ sessionCookie: [] }],
    responses: {
      200: { description: 'The invitations', content: { 'application/json': { schema: { type: 'object', required: ['invitations'], properties: { invitations: { type: 'array', items: { type: 'object', required: ['businessName', 'role', 'expiresAt'], properties: { businessName: { type: 'string' }, role: { type: 'string', enum: ['owner', 'admin', 'recepcion', 'profesional'] }, expiresAt: { type: 'string', format: 'date-time' } } } } } } } } },
      401: { description: 'No valid credentials' },
      403: { description: 'An API key: only a person joins a business' },
    },
  },
})

import { getContainer } from '../../utils/container'
import { receivedInvitations } from '../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => receivedInvitations(getContainer(config).team, principal))
})
