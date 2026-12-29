defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'acceptInvitation',
    summary: 'Accept an invitation',
    description:
      'Any signed-in person whose verified email is the invited one, with the id from the link in the invitation email. Joins the business with the invited role, all together or not at all, and makes it the active business of the calling session. A professional gets their record in the agenda, in the first location (created if there is none) (NA-13).',
    security: [{ sessionCookie: [] }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['invitationId'], properties: { invitationId: { type: 'string', description: 'From the link in the email, after `#invitacion=`' } } } } },
    },
    responses: {
      200: { description: 'Joined', content: { 'application/json': { schema: { type: 'object', required: ['tenantId'], properties: { tenantId: { type: 'string' } } } } } },
      400: { description: 'Invalid body' },
      401: { description: 'No valid credentials' },
      402: { description: '`plan_limit_reached`: the plan has no place for another professional (or for a first location)', content: { 'application/json': { schema: { type: 'object', required: ['code', 'limit', 'message'], properties: { code: { type: 'string', enum: ['plan_limit_reached'] }, limit: { type: 'string', enum: ['maxProfessionals', 'maxLocations'] }, message: { type: 'string' } } } } } },
      403: { description: 'An API key: only a person joins a business' },
      404: { description: 'No pending invitation with that id for the verified email of the caller: expired, cancelled, used or made to someone else' },
      423: { description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated', content: { 'application/json': { schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } } } } },
    },
  },
})

import { AcceptInvitationRequestSchema } from '@saas/shared'
import { getContainer } from '../../utils/container'
import { acceptInvitation } from '../../utils/endpoints'
import { asTenantWrite, requirePrincipal } from '../../utils/principal'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, AcceptInvitationRequestSchema.parse)
  return asTenantWrite(event, async () => {
    const joined = await acceptInvitation(getContainer(config).team, principal, body)
    event.context.tenantId = joined.tenantId
    return joined
  })
})
