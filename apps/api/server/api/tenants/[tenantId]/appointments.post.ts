defineRouteMeta({
  openAPI: {
    tags: ['appointments'],
    operationId: 'bookAppointment',
    summary: 'Book an appointment',
    description:
      'Books a professional for a service at `startsAt` (rule 2). Requires `agenda:all`, or `agenda:own` for the professional linked to the caller. The start must be a slot the availability engine offers; two bookings of the same time never both succeed: the loser gets 409 `slot_taken` with up to three nearby alternatives.',
    security: [{ sessionCookie: [] }, { apiKey: [] }],
    parameters: [{ in: 'path', name: 'tenantId', required: true, description: 'Organization id', schema: { type: 'string' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['professionalId', 'serviceId', 'startsAt'],
            properties: {
              professionalId: { type: 'string', format: 'uuid' },
              serviceId: { type: 'string', format: 'uuid' },
              startsAt: { type: 'string', format: 'date-time', description: 'Instant with its offset, e.g. 2026-12-14T15:00:00Z' },
            },
          },
        },
      },
    },
    responses: {
      201: {
        description: 'The appointment, confirmed',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['id', 'status', 'locationId', 'professionalId', 'serviceId', 'startsAt', 'endsAt'],
              properties: {
                id: { type: 'string' },
                status: { type: 'string' },
                locationId: { type: 'string' },
                professionalId: { type: 'string' },
                serviceId: { type: 'string' },
                startsAt: { type: 'string', format: 'date-time' },
                endsAt: { type: 'string', format: 'date-time' },
              },
            },
          },
        },
      },
      400: { description: 'Invalid body' },
      401: { description: 'No valid credentials' },
      403: { description: 'Not a member of this tenant, no agenda permission, or own agenda only and another professional. An API key whose business lost the `api-access` module gets `data: { code: \'module_disabled\', module, message }` (SA-14).' },
      402: {
        description: "`plan_limit_reached`: the tenant's plan allows no more appointments this month (`limit`: `maxBookingsPerMonth`)",
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['code', 'limit', 'message'],
              properties: {
                code: { type: 'string', enum: ['plan_limit_reached'] },
                limit: { type: 'string', enum: ['maxProfessionals', 'maxLocations', 'maxBookingsPerMonth'] },
                message: { type: 'string' },
              },
            },
          },
        },
      },
      404: { description: 'The professional or the service does not exist in this tenant' },
      423: {
        description: '`tenant_suspended`: staff suspended the business; its data is read-only until it is reactivated',
        content: {
          'application/json': {
            schema: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: ['tenant_suspended'] }, message: { type: 'string' } } },
          },
        },
      },
      409: {
        description: '`slot_taken`: another booking took the time just now. `slot_unavailable`: the time is not offered. Both list up to three alternatives.',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['code', 'message', 'alternatives'],
              properties: {
                code: { type: 'string', enum: ['slot_taken', 'slot_unavailable'] },
                message: { type: 'string' },
                alternatives: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['startsAt', 'endsAt'],
                    properties: { startsAt: { type: 'string', format: 'date-time' }, endsAt: { type: 'string', format: 'date-time' } },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
})

import { PlanLimitReachedError, SlotTakenError, SlotUnavailableError, TenantSuspendedError } from '@saas/core'
import { BookAppointmentRequestSchema } from '@saas/shared'
import { getContainer } from '../../../utils/container'
import { bookAppointment, bookingConflict, planLimitReached, tenantSuspended } from '../../../utils/endpoints'
import { asHttpAsync, requirePrincipal } from '../../../utils/principal'

/** Books an appointment. Authorization happens in the shared `bookAppointment`, like the MCP tool. */
export default defineEventHandler(async (event) => {
  const tenantId = getRouterParam(event, 'tenantId') ?? ''
  // Logged even when access is denied, so cross-tenant attempts are visible.
  event.context.tenantId = tenantId
  const config = useRuntimeConfig(event)
  const principal = await requirePrincipal(event, config)
  const body = await readValidatedBody(event, BookAppointmentRequestSchema.parse)
  try {
    const booked = await asHttpAsync(() => bookAppointment(getContainer(config).bookAppointment, principal, tenantId, body))
    setResponseStatus(event, 201)
    return booked
  } catch (e) {
    // The tenant is suspended (SA-03): read-only until staff reactivate it.
    if (e instanceof TenantSuspendedError) {
      setResponseStatus(event, 423)
      return tenantSuspended(e)
    }
    // Same top-level shape as the 409: which limit, so the panel can offer an upgrade (SA-07).
    if (e instanceof PlanLimitReachedError) {
      setResponseStatus(event, 402)
      return planLimitReached(e)
    }
    if (!(e instanceof SlotTakenError || e instanceof SlotUnavailableError)) throw e
    setResponseStatus(event, 409)
    return bookingConflict(e)
  }
})
