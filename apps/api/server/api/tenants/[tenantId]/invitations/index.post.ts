defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'inviteMember',
    summary: 'Invite someone to the team',
    description:
      'Owner or admin of the tenant; never an API key. Only an owner invites owners. Emails the person a link to accept, for 7 days. Inviting the same email again replaces the pending invitation and sends the email again. The invitation stands even when the email fails: `email` says what became of it. At most 20 in 24 hours per business and per person (NA-13).',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['email', 'role'], properties: { email: { type: 'string' }, role: { type: 'string', enum: ['owner', 'admin', 'recepcion', 'profesional'] } } } } },
    },
    responses: {
      201: { description: 'The pending invitation', content: { 'application/json': { schema: { type: 'object', required: ['id', 'expiresAt', 'email', 'professionalsFull'], properties: { id: { type: 'string' }, expiresAt: { type: 'string', format: 'date-time' }, email: { type: 'string', enum: ['sent', 'failed', 'uncertain'], description: 'What became of the email' }, professionalsFull: { type: 'boolean', description: 'The plan has no place for another professional now' } } } } } },
      400: { description: 'A field is malformed; the message names it' },
      401: { description: 'No valid credentials' },
      403: { description: 'Not an owner or admin of this tenant, an API key, or something only an owner may do (naming, changing or removing an owner)' },
      409: { description: '`already_member`: that email belongs to a member (in `data.code`)' },
      423: { description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated', content: { 'application/json': { schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } } } } },
      429: { description: '`too_many_invitations`: 20 in 24 hours, by the business or by the caller (in `data.code`)' },
    },
  },
})

import { InviteMemberRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { inviteMember } from '../../../../utils/endpoints'
import { asTenantWrite, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, InviteMemberRequestSchema.parse)
  return asTenantWrite(event, async () => {
    const invited = await inviteMember(getContainer(config).team, principal, tenantId, body)
    setResponseStatus(event, 201)
    return invited
  })
})
