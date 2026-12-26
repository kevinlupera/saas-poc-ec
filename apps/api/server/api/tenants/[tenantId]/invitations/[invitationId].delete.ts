defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'cancelInvitation',
    summary: 'Cancel a pending invitation',
    description:
      'Owner or admin of the tenant; never an API key. Only an owner cancels an invitation as owner. The person can no longer accept it (NA-13).',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }, { in: 'path', name: 'invitationId', required: true, description: 'Invitation id', schema: { type: 'string' } }],
    responses: {
      200: { description: 'Cancelled', content: { 'application/json': { schema: { type: 'object', required: ['id', 'status'], properties: { id: { type: 'string' }, status: { type: 'string', enum: ['cancelled'] } } } } } },
      401: { description: 'No valid credentials' },
      403: { description: 'Not an owner or admin of this tenant, an API key, or something only an owner may do (naming, changing or removing an owner)' },
      404: { description: 'No such member or pending invitation in this business' },
      423: { description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated', content: { 'application/json': { schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } } } } },
    },
  },
})

import { getContainer } from '../../../../utils/container'
import { cancelInvitation } from '../../../../utils/endpoints'
import { asTenantWrite, requirePrincipal } from '../../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asTenantWrite(event, () => cancelInvitation(getContainer(config).team, principal, tenantId, getRouterParam(event, 'invitationId') ?? ''))
})
