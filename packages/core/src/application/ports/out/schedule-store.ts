import type { OutsideProfessional, Schedule, ScheduleBlock } from '../../../domain/schedule.ts'
import type { PlanLimitHit } from './team-store.ts'

/**
 * Driven port: the weekly hours of a business and its professionals (NA-14). Callers authorize and validate first. Each
 * write replaces a whole week, one at a time per business, so no two of them leave a professional outside the opening
 * hours. Booked appointments are never touched.
 */
export interface ScheduleStore {
  /** Archived professionals left out. */
  get(tenantId: string): Promise<Schedule>
  /** Creates the first location when there is none. Refused whole while an active professional would be outside. */
  setOpening(tenantId: string, blocks: ScheduleBlock[]): Promise<Schedule | PlanLimitHit | { outside: OutsideProfessional[] } | 'suspended'>
  /** Another tenant's or an archived professional is `'not_found'`. */
  setProfessional(tenantId: string, professionalId: string, blocks: ScheduleBlock[]): Promise<Schedule | { outsideWeekdays: number[] } | 'not_found' | 'suspended'>
}
