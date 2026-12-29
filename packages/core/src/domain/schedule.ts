// Weekly hours (NA-14): when the business opens and when each professional works, in the location's local wall time.
// A day may have several blocks (a split shift). A professional never works outside the opening hours.

/** `HH:MM`, zero-padded, so times compare as text; `end` may be `24:00`. `weekday` 0 = Sunday ... 6 = Saturday. */
export interface ScheduleBlock {
  weekday: number
  start: string
  end: string
}

export interface ProfessionalSchedule {
  id: string
  name: string
  /** The member who is this professional, or null. */
  userId: string | null
  blocks: ScheduleBlock[]
}

/** Sorted by weekday and start. The MVP has one location per business: these are its hours. */
export interface Schedule {
  /** IANA zone the times are in; null while the business has no location. */
  timeZone: string | null
  blocks: ScheduleBlock[]
  professionals: ProfessionalSchedule[]
}

/** A professional whose hours do not fit the opening hours, and on which weekdays. */
export interface OutsideProfessional {
  id: string
  name: string
  weekdays: number[]
}

export class InvalidScheduleError extends Error {
  override readonly name = 'InvalidScheduleError'
}
export class ProfessionalNotFoundError extends Error {
  override readonly name = 'ProfessionalNotFoundError'
}
/** The professional's hours leave the opening hours. */
export class OutsideOpeningHoursError extends Error {
  override readonly name = 'OutsideOpeningHoursError'
  readonly code = 'outside_opening_hours' as const
  readonly weekdays: number[]
  constructor(weekdays: number[]) {
    super('The professional would work outside the opening hours of the business')
    this.weekdays = weekdays
  }
}
/** The new opening hours leave professionals outside: change their hours first. Nobody's hours are cut silently. */
export class ProfessionalsOutsideError extends Error {
  override readonly name = 'ProfessionalsOutsideError'
  readonly code = 'professionals_outside' as const
  readonly professionals: OutsideProfessional[]
  constructor(professionals: OutsideProfessional[]) {
    super('Some professionals work outside these opening hours: change their hours first')
    this.professionals = professionals
  }
}

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const MAX_BLOCKS_PER_DAY = 10

const byTime = (a: ScheduleBlock, b: ScheduleBlock) => a.weekday - b.weekday || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)

/** Joins blocks that touch or overlap (9:00-13:00 and 13:00-19:00 are 9:00-19:00): a service may span the join. */
function joined(blocks: readonly ScheduleBlock[]): ScheduleBlock[] {
  const out: ScheduleBlock[] = []
  for (const b of [...blocks].sort(byTime)) {
    const last = out.at(-1)
    if (last?.weekday === b.weekday && b.start <= last.end) {
      if (b.end > last.end) last.end = b.end
    } else out.push({ ...b })
  }
  return out
}

/** Checks a whole week and returns it sorted, with touching blocks joined. No blocks = closed. Throws `InvalidScheduleError`. */
export function validateWeek(input: { blocks?: unknown }): ScheduleBlock[] {
  if (!Array.isArray(input.blocks)) throw new InvalidScheduleError('blocks must be a list')
  if (input.blocks.length > 7 * MAX_BLOCKS_PER_DAY) throw new InvalidScheduleError(`blocks must have at most ${MAX_BLOCKS_PER_DAY} per day`)
  const blocks = input.blocks.map((value: unknown, i): ScheduleBlock => {
    const { weekday, start, end } = (value ?? {}) as Record<string, unknown>
    if (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new InvalidScheduleError(`blocks[${i}].weekday must be from 0 (Sunday) to 6 (Saturday)`)
    if (typeof start !== 'string' || !TIME.test(start)) throw new InvalidScheduleError(`blocks[${i}].start must be a time as HH:MM`)
    if (typeof end !== 'string' || (end !== '24:00' && !TIME.test(end))) throw new InvalidScheduleError(`blocks[${i}].end must be a time as HH:MM, or 24:00`)
    if (start >= end) throw new InvalidScheduleError(`blocks[${i}] must start before it ends: split a shift past midnight in two days`)
    return { weekday, start, end }
  })
  const sorted = [...blocks].sort(byTime)
  sorted.forEach((b, i) => {
    const before = sorted[i - 1]
    if (before?.weekday === b.weekday && b.start < before.end) throw new InvalidScheduleError(`blocks overlap on weekday ${b.weekday}: ${before.start}-${before.end} and ${b.start}-${b.end}`)
    if (sorted[i - MAX_BLOCKS_PER_DAY]?.weekday === b.weekday) throw new InvalidScheduleError(`blocks must have at most ${MAX_BLOCKS_PER_DAY} per day`)
  })
  return joined(blocks)
}

/** The weekdays on which some block of `hours` is not wholly inside one block of `opening`. */
export function weekdaysOutside(hours: readonly ScheduleBlock[], opening: readonly ScheduleBlock[]): number[] {
  const open = joined(opening)
  const outside = hours.filter((h) => !open.some((o) => o.weekday === h.weekday && o.start <= h.start && h.end <= o.end))
  return [...new Set(outside.map((h) => h.weekday))].sort()
}
