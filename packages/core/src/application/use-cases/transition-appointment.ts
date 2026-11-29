import { type AppointmentStatus, canTransition, InvalidTransitionError, isAppointmentStatus } from '../../domain/appointment-status.ts'
import type { AppointmentEventPublisher } from '../ports/out/appointment-event-publisher.ts'
import type { AppointmentRepository, AppointmentStatusChange } from '../ports/out/appointment-repository.ts'

export interface TransitionAppointmentInput {
  tenantId: string
  appointmentId: string
  to: AppointmentStatus
  /** Who requests the change (user or API key id). Authorize the principal before calling. */
  actorId: string
  /** Why. Mandatory: every change of the audit log records it. */
  reason: string
}

export type TransitionAppointment = (input: TransitionAppointmentInput) => Promise<AppointmentStatusChange>

/** Unknown appointment, or one of another tenant (indistinguishable on purpose). */
export class AppointmentNotFoundError extends Error {
  override readonly name = 'AppointmentNotFoundError'
}
/** Another request changed the status between our read and our write. Retry from the fresh state. */
export class TransitionConflictError extends Error {
  override readonly name = 'TransitionConflictError'
}

export const makeTransitionAppointment =
  (deps: { appointments: AppointmentRepository; events: AppointmentEventPublisher; now?: () => Date }): TransitionAppointment =>
  async ({ tenantId, appointmentId, to, actorId, reason }) => {
    const why = typeof reason === 'string' ? reason.trim() : ''
    if (!why) throw new InvalidTransitionError('A status change needs a reason')
    if (!actorId) throw new InvalidTransitionError('A status change needs an actor')
    if (!isAppointmentStatus(to)) throw new InvalidTransitionError(`Unknown status: ${String(to)}`)

    const from = await deps.appointments.findStatus(tenantId, appointmentId)
    if (!from) throw new AppointmentNotFoundError('Appointment not found')
    if (!canTransition(from, to)) throw new InvalidTransitionError(`Cannot move an appointment from ${from} to ${to}`)

    const change: AppointmentStatusChange = { tenantId, appointmentId, from, to, actorId, reason: why, changedAt: (deps.now ?? (() => new Date()))() }
    if (!(await deps.appointments.applyTransition(change))) {
      throw new TransitionConflictError('The appointment changed meanwhile; reload it and try again')
    }
    // Only committed changes are announced. A failed publish rejects, but the change stays recorded.
    await deps.events.publish({ type: 'appointment.status_changed', ...change })
    return change
  }
