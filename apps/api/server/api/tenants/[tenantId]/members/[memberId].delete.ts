defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'removeMember',
    summary: 'Remove a member from the team',
    description:
      "Owner or admin of the tenant; never an API key. Only an owner removes an owner, and one always remains. Access ends on the member's next request, on every device and through agents, and their pending invitations are cancelled. A professional stops being bookable and frees their place in the plan; their record and appointments stay. API keys belong to the business and keep working (NA-13).",
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }, { in: 'path', name: 'memberId', required: true, description: 'Member id, from the team', schema: { type: 'string' } }],
    responses: {
      200: { description: 'What the removal leaves behind', content: { 'application/json': { schema: { type: 'object', required: ['upcomingAppointments'], properties: { upcomingAppointments: { type: 'integer', description: 'Appointments still to come of a professional who left the agenda; they stay booked' } } } } } },
      401: { description: 'No valid credentials' },
      403: { description: 'Not an owner or admin of this tenant, an API key, or something only an owner may do (naming, changing or removing an owner)' },
      404: { description: 'No such member or pending invitation in this business' },
      409: { description: '`last_owner`: a business always keeps an owner (in `data.code`)' },
      423: { description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated', content: { 'application/json': { schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } } } } },
    },
  },
})

import { getContainer } from '../../../../utils/container'
import { removeMember } from '../../../../utils/endpoints'
import { asTenantWrite, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asTenantWrite(event, () => removeMember(getContainer(config).team, principal, tenantId, getRouterParam(event, 'memberId') ?? ''))
})
