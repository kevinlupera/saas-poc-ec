/**
 * Appointment lifecycle (issue T-05): held -> pending -> confirmed -> arrived -> in_progress -> completed,
 * one step at a time. cancelled and no_show are reachable from every non-terminal state.
 * completed, cancelled and no_show are terminal. The database check constraint mirrors this list.
 */
export const APPOINTMENT_STATUSES = ['held', 'pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show'] as const
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]

const NEXT: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> = {
  held: ['pending', 'cancelled', 'no_show'],
  pending: ['confirmed', 'cancelled', 'no_show'],
  confirmed: ['arrived', 'cancelled', 'no_show'],
  arrived: ['in_progress', 'cancelled', 'no_show'],
  in_progress: ['completed', 'cancelled', 'no_show'],
  completed: [],
  cancelled: [],
  no_show: [],
}

export const isAppointmentStatus = (value: unknown): value is AppointmentStatus =>
  typeof value === 'string' && (APPOINTMENT_STATUSES as readonly string[]).includes(value)

export function canTransition(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return isAppointmentStatus(from) && isAppointmentStatus(to) && NEXT[from].includes(to)
}

export function isTerminal(status: AppointmentStatus): boolean {
  return isAppointmentStatus(status) && NEXT[status].length === 0
}

export class InvalidTransitionError extends Error {
  override readonly name = 'InvalidTransitionError'
}
