import type { AppointmentStatusChange } from './appointment-repository.ts'

export interface AppointmentStatusChanged extends AppointmentStatusChange {
  type: 'appointment.status_changed'
}

/**
 * Driven port: hook point for the configured notifications. Called after the change is committed.
 * Delivery (queue, retries, providers) belongs to the notification adapter (T-06), not to this port.
 */
export interface AppointmentEventPublisher {
  publish(event: AppointmentStatusChanged): Promise<void>
}
