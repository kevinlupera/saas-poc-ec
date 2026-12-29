defineRouteMeta({
  openAPI: {
    tags: ['team'],
    operationId: 'listTeam',
    summary: 'The team of this business',
    description:
      'Owner or admin of the tenant; never an API key. Members with their role and, if they take appointments, their professional record; pending invitations; and active professionals against the limit of the plan (NA-13).',
    security: [{ sessionCookie: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    responses: {
      200: { description: 'The team', content: { 'application/json': { schema: { type: 'object', required: ['members', 'invitations', 'professionals'], properties: { members: { type: 'array', items: { type: 'object', required: ['id', 'userId', 'name', 'email', 'role', 'joinedAt', 'professional'], properties: { id: { type: 'string' }, userId: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, role: { type: 'string' }, joinedAt: { type: 'string', format: 'date-time' }, professional: { type: 'object', nullable: true, description: 'Null when they take no appointments', required: ['id', 'hasHours'], properties: { id: { type: 'string' }, hasHours: { type: 'boolean', description: 'Without weekly hours they offer no time' } } } } } }, invitations: { type: 'array', items: { type: 'object', required: ['id', 'email', 'role', 'expiresAt'], properties: { id: { type: 'string', nullable: true, description: 'To cancel it; null when the caller may not (an admin, on an invitation as owner)' }, email: { type: 'string' }, role: { type: 'string', enum: ['owner', 'admin', 'recepcion', 'profesional'] }, expiresAt: { type: 'string', format: 'date-time' } } } }, professionals: { type: 'object', required: ['used', 'limit'], properties: { used: { type: 'integer' }, limit: { type: 'integer', nullable: true, description: 'Null: no limit' } } } } } } } },
      401: { description: 'No valid credentials' },
      403: { description: 'Not an owner or admin of this tenant, an API key, or something only an owner may do (naming, changing or removing an owner)' },
    },
  },
})

import { getContainer } from '../../../utils/container'
import { listTeam } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  return asHttpAsync(() => listTeam(getContainer(config).team, principal, tenantId))
})
