defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'changeMemberRole',
    summary: "Change a member's role",
    description:
      "Owner or admin of the tenant; never an API key. Only an owner gives or takes the role of owner, and one always remains. It takes effect on the member's next request. `profesional` joins the agenda and takes a place in the plan; `recepcion` leaves it, its appointments staying booked; `admin` and `owner` keep taking appointments. Cancels the pending invitations the member could no longer make (NA-13).",
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }, { in: 'path', name: 'memberId', required: true, description: 'Member id, from the team', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['role'], properties: { role: { type: 'string', enum: ['owner', 'admin', 'recepcion', 'profesional'] } } } } },
    },
    responses: {
      200: { description: 'What the change leaves behind', content: { 'application/json': { schema: { type: 'object', required: ['upcomingAppointments'], properties: { upcomingAppointments: { type: 'integer', description: 'Appointments still to come of a professional who left the agenda; they stay booked' } } } } } },
      400: { description: 'A field is malformed; the message names it' },
      401: { description: 'No valid credentials' },
      402: { description: '`plan_limit_reached`: the plan has no place for another professional (or for a first location)', content: { 'application/json': { schema: { type: 'object', required: ['code', 'limit', 'message'], properties: { code: { type: 'string', enum: ['plan_limit_reached'] }, limit: { type: 'string', enum: ['maxProfessionals', 'maxLocations'] }, message: { type: 'string' } } } } } },
      403: { description: 'Not an owner or admin of this tenant, an API key, or something only an owner may do (naming, changing or removing an owner)' },
      404: { description: 'No such member or pending invitation in this business' },
      409: { description: '`last_owner`: a business always keeps an owner (in `data.code`)' },
      423: { description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated', content: { 'application/json': { schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } } } } },
    },
  },
})

import { ChangeMemberRoleRequestSchema } from '@saas/shared'
import { getContainer } from '../../../../utils/container'
import { changeMemberRole } from '../../../../utils/endpoints'
import { asTenantWrite, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, ChangeMemberRoleRequestSchema.parse)
  return asTenantWrite(event, () => changeMemberRole(getContainer(config).team, principal, tenantId, getRouterParam(event, 'memberId') ?? '', body))
})
