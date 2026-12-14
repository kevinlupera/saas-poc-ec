/**
 * Slot availability (rule 1, T-02): which start times are offered for a service with each professional
 * at a location. Pure: the caller loads schedules, appointments and rules and passes them in, with the
 * current instant (`now`). Every booking surface (public page, panel, MCP tools, the atomic booking
 * re-check) uses this function, so they never disagree on a slot.
 *
 * Schedules are local wall time of the location and are converted per local date with its IANA zone
 * (`localToUtc`), so daylight-saving days never duplicate or misplace a slot. Intervals are half-open
 * `[start, end)`: touching intervals do not overlap.
 */
import { isValidTimeZone, localToUtc, utcToLocal } from './time.ts'
import { type AppointmentStatus, isAppointmentStatus } from './appointment-status.ts'

/** A block of local wall time, `HH:MM` (or `HH:MM:SS`, as a Postgres `time` reads); `end` may be `24:00`. */
export interface LocalBlock {
  start: string
  end: string
}
/** Blocks per weekday: exactly 7 entries, index 0 = Sunday ... 6 = Saturday (like `schedule_rule.weekday`). */
export type WeeklyHours = readonly (readonly LocalBlock[])[]
/** Replaces the weekly hours of one local date (`YYYY-MM-DD`). No blocks = closed or absent all day. */
export interface DateException {
  date: string
  blocks: readonly LocalBlock[]
}
/** UTC instants, half-open `[start, end)`. */
export interface Interval {
  start: Date
  end: Date
}

export interface ExistingAppointment {
  start: Date
  end: Date
  status: AppointmentStatus
  /** Buffers of that appointment's service: they occupy the professional's agenda too. */
  bufferBeforeMin: number
  bufferAfterMin: number
  /** For `held` only: at or before `now`, the hold has expired and frees its time. */
  holdExpiresAt?: Date
}

export interface ResourceUnit {
  id: string
  /** Time this unit is already used, buffers included (expanded by the caller). */
  busy: readonly Interval[]
}

export interface AvailabilityRequest {
  /** IANA zone of the location. */
  timeZone: string
  /** Slots start inside this range. */
  range: Interval
  now: Date
  location: { hours: WeeklyHours; exceptions: readonly DateException[] }
  service: {
    durationMin: number
    bufferBeforeMin: number
    bufferAfterMin: number
    /** Each kind needs one free unit; an empty unit list means no slots (not an error). */
    requiredResources?: readonly { kind: string; resources: readonly ResourceUnit[] }[]
  }
  professionals: readonly {
    id: string
    hours: WeeklyHours
    exceptions: readonly DateException[]
    /** Blocks (NA-22) and external calendar events (NA-46): only their time matters. */
    busy: readonly Interval[]
    appointments: readonly ExistingAppointment[]
  }[]
  rules: {
    slotIntervalMin: number
    minNoticeMin: number
    /** Slots up to the end of the local date this many days after today (location zone). */
    maxDaysAhead: number
    /** Per professional per local date (by appointment start). */
    maxPerDay?: number
    /** Upcoming appointments per client; applies only when `client` is given. */
    maxPerClient?: number
  }
  /**
   * The client's upcoming appointments, counted like the caps: only occupying ones (not cancelled,
   * no-show or expired holds). The engine trusts this number.
   */
  client?: { upcomingAppointments: number }
}

export interface Slot {
  professionalId: string
  start: Date
  /** `start` + service duration; buffers are not part of the slot. */
  end: Date
}

export class InvalidAvailabilityRequestError extends Error {
  override readonly name = 'InvalidAvailabilityRequestError'
  readonly field: string
  constructor(field: string, problem: string) {
    super(`Invalid availability request: ${field} ${problem}`)
    this.field = field
  }
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
// Accepts what a Postgres `time` column returns: fractions of a second (dropped), as `time.ts` does.
const TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/
const END_OF_DAY = 24 * 60 * 60
/** Upper bound for `rules.maxDaysAhead`: keeps every date the engine walks a valid `Date` and the work bounded. */
export const MAX_DAYS_AHEAD_LIMIT = 365

/** Seconds since local midnight, or undefined when malformed. `24:00` (end of day) is allowed. */
function secondsOf(time: unknown): number | undefined {
  const m = typeof time === 'string' ? TIME.exec(time) : null
  if (!m) return undefined
  const [h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)]
  if (mi > 59 || s > 59 || h > 24 || (h === 24 && (mi > 0 || s > 0))) return undefined
  return (h * 60 + mi) * 60 + s
}

function isRealDate(date: unknown): date is string {
  const m = typeof date === 'string' ? DATE.exec(date) : null
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

const isInstant = (d: unknown): d is Date => d instanceof Date && Number.isFinite(d.getTime())

function validate(req: AvailabilityRequest): void {
  const fail = (field: string, problem: string): never => {
    throw new InvalidAvailabilityRequestError(field, problem)
  }
  const wholeMinutes = (field: string, value: unknown, min: number) => {
    if (!Number.isInteger(value) || (value as number) < min) fail(field, min > 0 ? 'must be a positive whole number' : 'must be a non-negative whole number')
  }
  const interval = (field: string, i: Interval | undefined) => {
    if (!i || !isInstant(i.start) || !isInstant(i.end) || i.start.getTime() >= i.end.getTime()) fail(field, 'must have valid instants with start before end')
  }
  const blocks = (field: string, list: readonly LocalBlock[] | undefined) => {
    if (!Array.isArray(list)) fail(field, 'must be a list of blocks')
    list?.forEach((b, i) => {
      const [start, end] = [secondsOf(b?.start), secondsOf(b?.end)]
      if (start === undefined || end === undefined) fail(`${field}[${i}]`, 'must be HH:MM times')
      else if (start >= end) fail(`${field}[${i}]`, 'must start before it ends')
    })
  }
  const schedule = (field: string, hours: WeeklyHours | undefined, exceptions: readonly DateException[] | undefined) => {
    if (!Array.isArray(hours) || hours.length !== 7) fail(`${field}.hours`, 'must have exactly 7 weekdays')
    hours?.forEach((day, i) => blocks(`${field}.hours[${i}]`, day))
    if (!Array.isArray(exceptions)) fail(`${field}.exceptions`, 'must be a list')
    const seen = new Set<string>()
    exceptions?.forEach((e, i) => {
      if (!isRealDate(e?.date)) fail(`${field}.exceptions[${i}].date`, 'must be a real YYYY-MM-DD date')
      if (seen.has(e.date)) fail(`${field}.exceptions[${i}].date`, `repeats ${e.date}`)
      seen.add(e.date)
      blocks(`${field}.exceptions[${i}].blocks`, e.blocks)
    })
  }

  if (!isValidTimeZone(req.timeZone)) fail('timeZone', 'must be an IANA time zone name')
  interval('range', req.range)
  if (!isInstant(req.now)) fail('now', 'must be a valid instant')
  wholeMinutes('service.durationMin', req.service?.durationMin, 1)
  wholeMinutes('service.bufferBeforeMin', req.service.bufferBeforeMin, 0)
  wholeMinutes('service.bufferAfterMin', req.service.bufferAfterMin, 0)
  wholeMinutes('rules.slotIntervalMin', req.rules?.slotIntervalMin, 1)
  wholeMinutes('rules.minNoticeMin', req.rules.minNoticeMin, 0)
  wholeMinutes('rules.maxDaysAhead', req.rules.maxDaysAhead, 0)
  if (req.rules.maxDaysAhead > MAX_DAYS_AHEAD_LIMIT) fail('rules.maxDaysAhead', `must be at most ${MAX_DAYS_AHEAD_LIMIT}`)
  if (req.rules.maxPerDay !== undefined) wholeMinutes('rules.maxPerDay', req.rules.maxPerDay, 0)
  if (req.rules.maxPerClient !== undefined) wholeMinutes('rules.maxPerClient', req.rules.maxPerClient, 0)
  // null and undefined both mean "no client context".
  if (req.client != null) wholeMinutes('client.upcomingAppointments', req.client.upcomingAppointments, 0)
  schedule('location', req.location?.hours, req.location?.exceptions)
  const list = (field: string, value: unknown) => {
    if (!Array.isArray(value)) fail(field, 'must be a list')
  }
  if (req.service.requiredResources !== undefined) list('service.requiredResources', req.service.requiredResources)
  req.service.requiredResources?.forEach((kind, k) => {
    list(`service.requiredResources[${k}].resources`, kind?.resources)
    kind.resources.forEach((unit, u) => {
      list(`service.requiredResources[${k}].resources[${u}].busy`, unit?.busy)
      unit.busy.forEach((b, i) => interval(`service.requiredResources[${k}].resources[${u}].busy[${i}]`, b))
    })
  })
  list('professionals', req.professionals)
  const ids = new Set<string>()
  req.professionals.forEach((p, i) => {
    const field = `professionals[${i}]`
    // A professional listed twice would get every slot twice.
    if (typeof p?.id !== 'string' || ids.has(p.id)) fail(`${field}.id`, 'must be a unique string')
    ids.add(p.id)
    schedule(field, p.hours, p.exceptions)
    list(`${field}.busy`, p.busy)
    list(`${field}.appointments`, p.appointments)
    p.busy.forEach((b, j) => interval(`${field}.busy[${j}]`, b))
    p.appointments.forEach((a, j) => {
      interval(`${field}.appointments[${j}]`, a)
      // A typo such as 'canceled' would otherwise occupy the time forever.
      if (!isAppointmentStatus(a.status)) fail(`${field}.appointments[${j}].status`, 'must be a known appointment status')
      wholeMinutes(`${field}.appointments[${j}].bufferBeforeMin`, a.bufferBeforeMin, 0)
      wholeMinutes(`${field}.appointments[${j}].bufferAfterMin`, a.bufferAfterMin, 0)
      if (a.holdExpiresAt !== undefined && !isInstant(a.holdExpiresAt)) fail(`${field}.appointments[${j}].holdExpiresAt`, 'must be a valid instant')
    })
  })
}

/**
 * Bookable slots per professional, sorted by start then professional id. Throws
 * `InvalidAvailabilityRequestError` (never partial results) when the request is malformed.
 */
export function availableSlots(req: AvailabilityRequest): Slot[] {
  validate(req)
  const zone = req.timeZone
  const { rules } = req
  const now = req.now.getTime()
  if (req.client && rules.maxPerClient !== undefined && req.client.upcomingAppointments >= rules.maxPerClient) return []
  // Booking window: from now + notice to the end of the local date `maxDaysAhead` days after today.
  const lastBookableDate = addDays(utcToLocal(req.now, zone).date, rules.maxDaysAhead)
  const from = Math.max(req.range.start.getTime(), now + rules.minNoticeMin * MINUTE)
  const to = Math.min(req.range.end.getTime(), endOfDate(lastBookableDate, zone))
  if (from >= to) return []
  const duration = req.service.durationMin * MINUTE
  const before = req.service.bufferBeforeMin * MINUTE
  const after = req.service.bufferAfterMin * MINUTE
  const step = rules.slotIntervalMin * MINUTE
  // The window is half-open: an end at local midnight adds no date.
  const firstDate = utcToLocal(new Date(from), zone).date
  const lastDate = utcToLocal(new Date(to - 1), zone).date
  const locationExceptions = byDate(req.location.exceptions)
  // Sorted and merged once, so every candidate is checked with a binary search.
  const resourceKinds = (req.service.requiredResources ?? []).map((kind) => kind.resources.map((unit) => merge(unit.busy.map(span))))

  const slots: Slot[] = []
  for (const professional of req.professionals) {
    const exceptions = byDate(professional.exceptions)
    const occupying = professional.appointments.filter((a) => occupies(a, now))
    const occupied = merge([
      ...professional.busy.map(span),
      ...occupying.map((a) => ({ start: a.start.getTime() - a.bufferBeforeMin * MINUTE, end: a.end.getTime() + a.bufferAfterMin * MINUTE })),
    ])
    // Overlapping blocks in the data would yield the same start twice.
    const offered = new Set<number>()
    // Daily cap: occupying appointments per local start date.
    const perDay = new Map<string, number>()
    for (const a of occupying) {
      const date = utcToLocal(a.start, zone).date
      perDay.set(date, (perDay.get(date) ?? 0) + 1)
    }
    for (let date = firstDate; date <= lastDate; date = addDays(date, 1)) {
      if (rules.maxPerDay !== undefined && (perDay.get(date) ?? 0) >= rules.maxPerDay) continue
      const opening = utcBlocks(date, req.location.hours, locationExceptions, zone)
      if (!opening.length) continue
      const working = utcBlocks(date, professional.hours, exceptions, zone)
      for (const o of opening) {
        for (const w of working) {
          const window = { start: Math.max(o.start, w.start), end: Math.min(o.end, w.end) }
          // The grid is anchored at the window start; a rejected candidate never shifts it.
          for (let start = window.start; start < to; start += step) {
            if (start + duration + after > window.end) break
            if (start - before < window.start || start < from || offered.has(start)) continue
            const need = { start: start - before, end: start + duration + after }
            if (overlaps(occupied, need) || !resourceKinds.every((units) => units.some((unit) => !overlaps(unit, need)))) continue
            offered.add(start)
            slots.push({ professionalId: professional.id, start: new Date(start), end: new Date(start + duration) })
          }
        }
      }
    }
  }
  return slots.sort((a, b) => a.start.getTime() - b.start.getTime() || (a.professionalId < b.professionalId ? -1 : a.professionalId > b.professionalId ? 1 : 0))
}

const MINUTE = 60_000

/** Epoch milliseconds, half-open `[start, end)`. */
interface Span {
  start: number
  end: number
}

const span = (i: Interval): Span => ({ start: i.start.getTime(), end: i.end.getTime() })

/** Cancelled, no-show and expired holds free their time; every other status occupies it. */
function occupies(a: ExistingAppointment, now: number): boolean {
  if (a.status === 'cancelled' || a.status === 'no_show') return false
  return !(a.status === 'held' && a.holdExpiresAt !== undefined && a.holdExpiresAt.getTime() <= now)
}

/** Sorted, non-overlapping spans (touching ones joined: the union is the same). */
function merge(spans: Span[]): Span[] {
  const merged: Span[] = []
  for (const s of spans.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1)
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end)
    else merged.push({ ...s })
  }
  return merged
}

/** Whether `need` overlaps any span of a merged list (half-open: touching does not count). */
function overlaps(merged: readonly Span[], need: Span): boolean {
  // First span that ends after `need` starts; it overlaps if it starts before `need` ends.
  let [lo, hi] = [0, merged.length]
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (merged[mid]!.end <= need.start) lo = mid + 1
    else hi = mid
  }
  return lo < merged.length && merged[lo]!.start < need.end
}

const byDate = (exceptions: readonly DateException[]) => new Map(exceptions.map((e) => [e.date, e.blocks]))

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** The blocks that apply on a local date (its exception, else its weekday), as UTC spans. */
function utcBlocks(date: string, hours: WeeklyHours, exceptions: Map<string, readonly LocalBlock[]>, zone: string): Span[] {
  const blocks = exceptions.get(date) ?? hours[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? []
  return blocks.map((b) => ({ start: blockEdge(date, b.start, zone, 'start'), end: blockEdge(date, b.end, zone, 'end') })).filter((b) => b.start < b.end)
}

/** A UTC instant's wall clock in the zone, read as if it were UTC (milliseconds). */
function wallMs(ms: number, zone: string): number {
  const l = utcToLocal(new Date(ms), zone)
  return Date.parse(`${l.date}T${l.time}Z`)
}

/**
 * The instant of a block's start or end. A block covers exactly the wall-clock time it names, so on a
 * daylight-saving day it differs from `localToUtc` in two cases:
 * - A time inside a spring-forward gap does not exist: it is clamped to the transition instant, so the
 *   block never stretches past it (01:00-02:30 on a 02:00 -> 03:00 night ends at the jump), and a
 *   block lying wholly inside the gap is empty.
 * - An ambiguous (fall-back) start takes its earlier pass, so the block keeps both passes of the
 *   repeated hour, and a date that starts at a repeated midnight starts where the previous one ended.
 *   An ambiguous end keeps `localToUtc`'s later pass.
 */
function blockEdge(date: string, time: string, zone: string, edge: 'start' | 'end'): number {
  const seconds = secondsOf(time)!
  if (seconds === END_OF_DAY) return endOfDate(date, zone)
  const naive = Date.parse(`${date}T00:00:00Z`) + seconds * 1000
  const r = localToUtc({ date, time }, zone).getTime()
  const shown = wallMs(r, zone)
  if (shown !== naive) {
    // In a gap `r` moved forward by the gap: the transition is the first second whose wall clock is past `naive`.
    let [lo, hi] = [r - (shown - naive), r]
    while (hi - lo > 1000) {
      const mid = lo + Math.floor((hi - lo) / 2000) * 1000
      if (wallMs(mid, zone) > naive) hi = mid
      else lo = mid
    }
    return hi
  }
  if (edge === 'start') {
    // Earlier pass: the same wall time under the offset in force a day before.
    const earlier = naive - (wallMs(r - 86_400_000, zone) - (r - 86_400_000))
    if (earlier < r && wallMs(earlier, zone) === naive) return earlier
  }
  return r
}

/**
 * The instant a local date ends. Not `localToUtc(next date 00:00)`: where a zone falls back at midnight
 * (Havana), that midnight happens twice and `localToUtc` takes the later one, so the date would run an
 * hour into the next one. The last second of the date plus one second is the earlier midnight.
 */
function endOfDate(date: string, zone: string): number {
  return localToUtc({ date, time: '23:59:59' }, zone).getTime() + 1000
}
