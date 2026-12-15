// What each endpoint does once the caller is authenticated. Shared by the HTTP route
// (server/api) and its MCP tool (server/mcp/tools), so both apply the same rules.
// Plain functions: no H3, no Nitro auto-imports. Core errors propagate; each adapter maps them.
import { authorizeAction, ForbiddenError, type BookAppointment, type Principal, type SlotTakenError, type SlotUnavailableError } from '@saas/core'
import type { BookAppointmentRequest, BookedAppointment, BookingConflict, HealthResponse } from '@saas/shared'

export const health = (): HealthResponse => ({ status: 'ok', service: 'saas-api' })

/** GET /api/me: the caller as the platform sees it. */
export const whoAmI = (principal: Principal): Principal => principal

/** GET /api/tenants/{tenantId}/me: the caller inside one tenant. Requires `agenda:own` there. */
export function tenantMe(principal: Principal, tenantId: string) {
  authorizeAction(principal, 'agenda:own', tenantId)
  return { tenantId, kind: principal.kind, role: principal.role, scopes: principal.scopes }
}

/**
 * POST /api/tenants/{tenantId}/appointments: books a professional for a service (rule 2). `agenda:all` books any
 * professional of the tenant; `agenda:own` only the professional linked to the caller's user (an API key has no
 * user, so never). Every denial is the same ForbiddenError.
 */
export async function bookAppointment(book: BookAppointment, principal: Principal, tenantId: string, body: BookAppointmentRequest): Promise<BookedAppointment> {
  let onlyLinkedUserId: string | undefined
  try {
    authorizeAction(principal, 'agenda:all', tenantId)
  } catch (e) {
    if (!(e instanceof ForbiddenError)) throw e
    authorizeAction(principal, 'agenda:own', tenantId)
    onlyLinkedUserId = principal.id
  }
  const booked = await book({
    tenantId,
    professionalId: body.professionalId,
    serviceId: body.serviceId,
    startsAt: new Date(body.startsAt),
    actorId: principal.id,
    onlyLinkedUserId,
  })
  return { ...booked, startsAt: booked.startsAt.toISOString(), endsAt: booked.endsAt.toISOString() }
}

/** The 409 body (and the MCP tool error) for a time that is taken or not offered. */
export const bookingConflict = (e: SlotTakenError | SlotUnavailableError): BookingConflict => ({
  code: e.code,
  message: e.message,
  alternatives: e.alternatives.map((a) => ({ startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString() })),
})
