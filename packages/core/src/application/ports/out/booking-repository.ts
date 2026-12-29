import type { AppointmentStatus } from '../../../domain/appointment-status.ts'
import type { ExistingAppointment, WeeklyHours } from '../../../domain/availability.ts'

/** What the slot engine needs to re-check one booking, all from one tenant. */
export interface BookingContext {
  location: { id: string; timeZone: string; hours: WeeklyHours }
  professional: {
    id: string
    /** Member linked to this professional; they may book their own agenda. */
    userId: string | null
    hours: WeeklyHours
    /** Appointments whose occupied time overlaps the requested window. */
    appointments: readonly ExistingAppointment[]
  }
  service: { id: string; durationMin: number; bufferBeforeMin: number; bufferAfterMin: number }
  /** Staff suspended the tenant (SA-03): it can book nothing, so no slot is offered as an alternative either. */
  suspended: boolean
}

export type BookingContextLookup = ({ found: true } & BookingContext) | { found: false; missing: 'professional' | 'service' }

export interface NewAppointment {
  tenantId: string
  locationId: string
  professionalId: string
  serviceId: string
  startsAt: Date
  endsAt: Date
  /** The appointment plus the service buffers at booking time. */
  occupiedFrom: Date
  occupiedTo: Date
  createdBy: string
  /** The booking's clock: overlapping holds that expired at or before it are cancelled first. */
  now: Date
}

export interface StoredAppointment {
  id: string
  status: AppointmentStatus
  startsAt: Date
  endsAt: Date
}

/** Driven port: appointment creation. The adapter guarantees that two occupying appointments of one professional never overlap. */
export interface BookingRepository {
  /** The location, professional and service in `tenantId`, or which of them does not exist there. */
  loadContext(tenantId: string, professionalId: string, serviceId: string, window: { from: Date; to: Date }): Promise<BookingContextLookup>
  /**
   * In ONE transaction: cancels the professional's overlapping expired holds (recording why), then creates the
   * appointment, confirmed. `'taken'` when another occupying appointment already holds any of that time.
   * `'plan_limit'` when the tenant's plan allows no more appointments this month (SA-07). `'suspended'` when staff
   * suspended the tenant (SA-03): its data is read-only. `'service_not_found'` when the service was
   * removed or archived since `loadContext` read it, `'professional_not_found'` when the professional left the agenda since then.
   */
  insert(appointment: NewAppointment): Promise<StoredAppointment | 'taken' | 'plan_limit' | 'suspended' | 'service_not_found' | 'professional_not_found'>
}
