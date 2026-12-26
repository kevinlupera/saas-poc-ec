import { availableSlots, type Slot } from '../../domain/availability.ts'
import type { AppointmentStatus } from '../../domain/appointment-status.ts'
import { localToUtc, utcToLocal } from '../../domain/time.ts'
import { PlanLimitReachedError } from '../../domain/plan.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { BookingContext, BookingRepository } from '../ports/out/booking-repository.ts'

/** Booking rules until they are configurable (NA-16): a 15-minute grid, no minimum notice, up to 60 days ahead. */
export const DEFAULT_BOOKING_RULES = { slotIntervalMin: 15, minNoticeMin: 0, maxDaysAhead: 60 } as const
type BookingRules = typeof DEFAULT_BOOKING_RULES

/** How many alternatives a rejected booking offers. */
export const MAX_ALTERNATIVES = 3

export interface BookAppointmentInput {
  tenantId: string
  professionalId: string
  serviceId: string
  startsAt: Date
  /** Who books (user, agent's user or API key id). Authorize the principal before calling. */
  actorId: string
  /** Set when the caller may only book their own agenda: the professional must be linked to this user. */
  onlyLinkedUserId?: string
}

export interface BookedAppointment {
  id: string
  status: AppointmentStatus
  locationId: string
  professionalId: string
  serviceId: string
  startsAt: Date
  endsAt: Date
}

export interface AlternativeSlot {
  startsAt: Date
  endsAt: Date
}

export type BookAppointment = (input: BookAppointmentInput) => Promise<BookedAppointment>

export class InvalidBookingRequestError extends Error {
  override readonly name = 'InvalidBookingRequestError'
}
/** The professional or the service does not exist in the tenant (another tenant's reads the same). */
export class BookingTargetNotFoundError extends Error {
  override readonly name = 'BookingTargetNotFoundError'
  readonly target: 'professional' | 'service'
  constructor(target: 'professional' | 'service') {
    super(`Unknown ${target}`)
    this.target = target
  }
}
/** The requested start is not a slot the engine offers for a reason other than an appointment (outside hours, off the grid, too soon or too far). */
export class SlotUnavailableError extends Error {
  override readonly name = 'SlotUnavailableError'
  readonly code = 'slot_unavailable'
  readonly alternatives: readonly AlternativeSlot[]
  constructor(alternatives: readonly AlternativeSlot[]) {
    super('That time is not available')
    this.alternatives = alternatives
  }
}
/** Another appointment holds the time: found by the re-check, or by the database when a concurrent booking won (rule 2). */
export class SlotTakenError extends Error {
  override readonly name = 'SlotTakenError'
  readonly code = 'slot_taken'
  readonly alternatives: readonly AlternativeSlot[]
  constructor(alternatives: readonly AlternativeSlot[]) {
    super('That time was just taken')
    this.alternatives = alternatives
  }
}

const DAY = 86_400_000

const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** Slots of the professional from the requested local date to seven days after it. */
function offeredSlots(ctx: BookingContext, startsAt: Date, now: Date, rules: BookingRules): Slot[] {
  const zone = ctx.location.timeZone
  const date = utcToLocal(startsAt, zone).date
  return availableSlots({
    timeZone: zone,
    range: { start: localToUtc({ date, time: '00:00' }, zone), end: localToUtc({ date: addDays(date, 8), time: '00:00' }, zone) },
    now,
    location: { hours: ctx.location.hours, exceptions: [] },
    service: { durationMin: ctx.service.durationMin, bufferBeforeMin: ctx.service.bufferBeforeMin, bufferAfterMin: ctx.service.bufferAfterMin },
    professionals: [{ id: ctx.professional.id, hours: ctx.professional.hours, exceptions: [], busy: [], appointments: ctx.professional.appointments }],
    rules,
  })
}

/** The offered slots nearest to `startsAt` (ties: earlier first), excluding it, sorted by start. */
export function nearestAlternatives(slots: readonly Slot[], startsAt: Date): AlternativeSlot[] {
  const at = startsAt.getTime()
  return slots
    .filter((s) => s.start.getTime() !== at)
    .sort((a, b) => Math.abs(a.start.getTime() - at) - Math.abs(b.start.getTime() - at) || a.start.getTime() - b.start.getTime())
    .slice(0, MAX_ALTERNATIVES)
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((s) => ({ startsAt: s.start, endsAt: s.end }))
}

/**
 * Rule 2: books a professional for a service at `startsAt`, or explains why not. The start must be a slot the engine
 * offers right now (re-check), and the repository's database guarantee decides a race: the loser gets
 * `SlotTakenError` with alternatives from a fresh read.
 */
export const makeBookAppointment =
  (deps: { bookings: BookingRepository; now?: () => Date }): BookAppointment =>
  async ({ tenantId, professionalId, serviceId, startsAt, actorId, onlyLinkedUserId }) => {
    if (!(startsAt instanceof Date) || !Number.isFinite(startsAt.getTime())) throw new InvalidBookingRequestError('startsAt must be a valid instant')
    if (!actorId) throw new InvalidBookingRequestError('A booking needs an actor')
    const now = (deps.now ?? (() => new Date()))()
    const rules = DEFAULT_BOOKING_RULES
    // Outside what the search range can offer (with room for any zone offset) nothing is offered: answer before any
    // read, and before date math that breaks past year 9999 (`toISOString` switches to `+010000-...`) or before year
    // 100 (`Date.UTC` maps years 0-99 to 1900-1999). The range ends 8 local days after the start date, so a start more
    // than 9 days in the past has no slot left.
    const t = startsAt.getTime()
    if (t > now.getTime() + (rules.maxDaysAhead + 2) * DAY || t < now.getTime() - 9 * DAY) throw new SlotUnavailableError([])
    // Wide enough for any zone's local dates around the search range.
    const window = { from: new Date(startsAt.getTime() - 2 * DAY), to: new Date(startsAt.getTime() + 9 * DAY) }
    const load = async () => {
      const ctx = await deps.bookings.loadContext(tenantId, professionalId, serviceId, window)
      if ('missing' in ctx) throw new BookingTargetNotFoundError(ctx.missing)
      return ctx
    }

    const ctx = await load()
    if (onlyLinkedUserId !== undefined && ctx.professional.userId !== onlyLinkedUserId) throw new ForbiddenError('Forbidden')
    // Before the slot checks: a suspended tenant gets no alternatives it could never book.
    if (ctx.suspended) throw new TenantSuspendedError()

    const slots = offeredSlots(ctx, startsAt, now, rules)
    const slot = slots.find((s) => s.start.getTime() === startsAt.getTime())
    if (!slot) {
      // Taken, not unavailable, when only existing appointments stand in the way: a racing booking that re-checks
      // after the winner committed must read the same as one that loses on the insert.
      const free = offeredSlots({ ...ctx, professional: { ...ctx.professional, appointments: [] } }, startsAt, now, rules)
      const alternatives = nearestAlternatives(slots, startsAt)
      if (free.some((s) => s.start.getTime() === startsAt.getTime())) throw new SlotTakenError(alternatives)
      throw new SlotUnavailableError(alternatives)
    }

    const stored = await deps.bookings.insert({
      tenantId,
      locationId: ctx.location.id,
      professionalId: ctx.professional.id,
      serviceId: ctx.service.id,
      startsAt: slot.start,
      endsAt: slot.end,
      occupiedFrom: new Date(slot.start.getTime() - ctx.service.bufferBeforeMin * 60_000),
      occupiedTo: new Date(slot.end.getTime() + ctx.service.bufferAfterMin * 60_000),
      createdBy: actorId,
      now,
    })
    if (stored === 'suspended') throw new TenantSuspendedError()
    if (stored === 'service_not_found') throw new BookingTargetNotFoundError('service')
    if (stored === 'professional_not_found') throw new BookingTargetNotFoundError('professional')
    if (stored === 'plan_limit') throw new PlanLimitReachedError('maxBookingsPerMonth')
    if (stored === 'taken') throw new SlotTakenError(nearestAlternatives(offeredSlots(await load(), startsAt, now, rules), startsAt))

    return {
      id: stored.id,
      status: stored.status,
      locationId: ctx.location.id,
      professionalId: ctx.professional.id,
      serviceId: ctx.service.id,
      startsAt: stored.startsAt,
      endsAt: stored.endsAt,
    }
  }
