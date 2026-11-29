import type { AppointmentStatus } from '../../../domain/appointment-status.ts'

/** One status change: who moved the appointment, from what to what, when and why. */
export interface AppointmentStatusChange {
  tenantId: string
  appointmentId: string
  from: AppointmentStatus
  to: AppointmentStatus
  actorId: string
  reason: string
  changedAt: Date
}

/** Driven port: appointment persistence, always scoped to one tenant. */
export interface AppointmentRepository {
  /** Current status, or undefined when the appointment does not exist in `tenantId`. */
  findStatus(tenantId: string, appointmentId: string): Promise<AppointmentStatus | undefined>
  /**
   * In ONE transaction: sets the status to `change.to` only if it is still `change.from`, and appends
   * `change` to the append-only history. Returns false and writes nothing when the status was no longer
   * `change.from` (another request moved it first), so two requests from the same state never both apply.
   */
  applyTransition(change: AppointmentStatusChange): Promise<boolean>
}
