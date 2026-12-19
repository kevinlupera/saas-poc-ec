import { z } from 'zod'

/** POST /api/tenants/{tenantId}/appointments body. `startsAt` is an instant with its offset (`Z` or `±HH:MM`). */
export const BookAppointmentRequestSchema = z.object({
  professionalId: z.uuid(),
  serviceId: z.uuid(),
  startsAt: z.iso.datetime({ offset: true }),
})
export type BookAppointmentRequest = z.infer<typeof BookAppointmentRequestSchema>

/** 201 response: the appointment created, instants as ISO strings in UTC. */
export const BookedAppointmentSchema = z.object({
  id: z.string(),
  status: z.string(),
  locationId: z.string(),
  professionalId: z.string(),
  serviceId: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
})
export type BookedAppointment = z.infer<typeof BookedAppointmentSchema>

/**
 * 409 response: `slot_taken` when another booking won the time just now (rule 2), `slot_unavailable` when the
 * time is not offered. Up to three nearby slots of the same professional and service.
 */
export const BookingConflictSchema = z.object({
  code: z.enum(['slot_taken', 'slot_unavailable']),
  message: z.string(),
  alternatives: z.array(z.object({ startsAt: z.string(), endsAt: z.string() })),
})
export type BookingConflict = z.infer<typeof BookingConflictSchema>
