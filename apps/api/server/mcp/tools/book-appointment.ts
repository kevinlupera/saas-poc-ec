import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { BookingTargetNotFoundError, InvalidBookingRequestError, PlanLimitReachedError, SlotTakenError, SlotUnavailableError, TenantSuspendedError } from '@saas/core'
import { BookAppointmentRequestSchema, BookedAppointmentSchema } from '@saas/shared'
import { z } from 'zod'
import { bookAppointment, bookingConflict, planLimitReached, tenantSuspended } from '../../utils/endpoints.ts'
import { guarded, ok, type ToolContext } from '../server.ts'

/** The API endpoint this tool exposes. Checked by `pnpm check:api`. */
export const route = 'POST /api/tenants/{tenantId}/appointments'

/**
 * Books an appointment, with the same rules and authorization as the HTTP route. It writes but destroys nothing and
 * mints no credential, so it needs no confirmation step; retrying a lost or duplicate booking answers `slot_taken`.
 */
export function register(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'book_appointment',
    {
      title: 'Book an appointment',
      description:
        'Books a professional for a service at an instant (ISO 8601 with offset). The time must be an offered slot. If it is taken or not offered, the error lists up to three nearby alternatives the user can pick from. If the business plan allows no more bookings this month, the error says `plan_limit_reached`; if the business is suspended, `tenant_suspended`.',
      inputSchema: {
        tenantId: z.string().optional().describe('Tenant (organization) id. Defaults to the tenant the user authorized.'),
        ...BookAppointmentRequestSchema.shape,
      },
      outputSchema: BookedAppointmentSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ tenantId, professionalId, serviceId, startsAt }) =>
      guarded(async () => {
        const target = tenantId ?? ctx.tokenTenantId ?? ''
        // No target means no tenant to log; `bookAppointment` still denies it.
        if (target) ctx.setTenant(target)
        try {
          return ok(await bookAppointment(ctx.bookAppointment, await ctx.principal(), target, { professionalId, serviceId, startsAt }))
        } catch (e) {
          if (e instanceof SlotTakenError || e instanceof SlotUnavailableError) {
            return { isError: true, content: [{ type: 'text', text: JSON.stringify(bookingConflict(e)) }] }
          }
          if (e instanceof TenantSuspendedError) return { isError: true, content: [{ type: 'text', text: JSON.stringify(tenantSuspended(e)) }] }
          if (e instanceof PlanLimitReachedError) return { isError: true, content: [{ type: 'text', text: JSON.stringify(planLimitReached(e)) }] }
          if (e instanceof BookingTargetNotFoundError) return { isError: true, content: [{ type: 'text', text: 'Not found' }] }
          if (e instanceof InvalidBookingRequestError) return { isError: true, content: [{ type: 'text', text: 'Bad request' }] }
          throw e
        }
      }),
  )
}
