/**
 * Time handling rules (T-04): instants are stored in UTC; schedule rules are stored as local wall
 * time of the location (sede) and converted with the location's IANA time zone when needed; display
 * converts a UTC instant to the zone of whoever looks at it (location in the panel, client on the
 * public page). Native `Intl` only: the zone database is the one shipped with the runtime.
 */

/** Zone of a location when none is chosen (NA-03). */
export const DEFAULT_TIME_ZONE = 'America/Guayaquil'

/** Wall-clock date and time in some zone. `date` is `YYYY-MM-DD`, `time` is `HH:MM` or `HH:MM:SS` (24h). */
export interface LocalDateTime {
  date: string
  time: string
}

/** A UTC instant seen in a zone. `time` is always `HH:MM:SS`; `weekday` is 0 = Sunday ... 6 = Saturday. */
export interface ZonedDateTime extends LocalDateTime {
  weekday: number
}

const DAY_MS = 86_400_000
// IANA names only: fixed offsets such as "+05:00" are accepted by Intl but carry no DST rules.
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
// Accepts what a Postgres `time` column returns: fractions of a second (dropped) and 24:00.
const TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, f)
  }
  return f
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || !ZONE_NAME.test(timeZone)) return false
  try {
    formatter(timeZone)
    return true
  } catch {
    return false
  }
}

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  if (!isValidTimeZone(timeZone)) throw new RangeError(`Invalid IANA time zone: ${String(timeZone)}`)
  return formatter(timeZone)
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** Wall-clock fields of `ms` (whole seconds) in the zone, plus those fields read as if they were UTC. */
function wallClock(ms: number, f: Intl.DateTimeFormat) {
  const parts: Record<string, string> = {}
  for (const p of f.formatToParts(ms)) parts[p.type] = p.value
  const n = (type: string) => Number(parts[type])
  const [y, mo, d, h, mi, s] = [n('year'), n('month'), n('day'), n('hour'), n('minute'), n('second')] as const
  return { y, mo, d, h, mi, s, weekday: WEEKDAYS.indexOf(parts.weekday ?? ''), asUtc: Date.UTC(y, mo - 1, d, h, mi, s) }
}

/** Offset of the zone from UTC at instant `ms`, in milliseconds (local = UTC + offset). */
function offsetAt(ms: number, f: Intl.DateTimeFormat): number {
  const whole = Math.floor(ms / 1000) * 1000
  return wallClock(whole, f).asUtc - whole
}

function parseLocal({ date, time }: LocalDateTime): number {
  const dm = DATE.exec(String(date))
  const tm = TIME.exec(String(time))
  if (!dm || !tm) throw new RangeError(`Invalid local date/time: ${String(date)} ${String(time)}`)
  const [y, mo, d, h, mi, s] = [Number(dm[1]), Number(dm[2]), Number(dm[3]), Number(tm[1]), Number(tm[2]), Number(tm[3] ?? 0)] as const
  const day = new Date(Date.UTC(y, mo - 1, d))
  // 24:00 (exactly) is the midnight that ends the day, as in Postgres: 00:00 of the next day.
  const endOfDay = h === 24 && mi === 0 && s === 0
  if ((h > 23 && !endOfDay) || mi > 59 || s > 59 || day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) {
    throw new RangeError(`Invalid local date/time: ${date} ${time}`)
  }
  return day.getTime() + ((h * 60 + mi) * 60 + s) * 1000
}

/**
 * The UTC instant of a wall-clock time in `timeZone` (e.g. a schedule rule of a location).
 * - DST gap (the local time does not exist): it moves forward by the length of the gap, so
 *   02:30 on a spring-forward night of a one-hour jump at 02:00 becomes 03:30 of the new offset.
 * - DST overlap (the local time happens twice): the later instant wins (the post-transition offset),
 *   the same rule as Postgres `at time zone`, so SQL and core never disagree on a slot.
 * Assumes zone transitions are more than ~38 hours apart, which holds for the IANA database.
 */
export function localToUtc(local: LocalDateTime, timeZone: string): Date {
  const f = zoneFormatter(timeZone)
  const naive = parseLocal(local)
  // Offsets a day before and after bracket any single transition near this wall-clock time.
  const before = offsetAt(naive - DAY_MS, f)
  const after = offsetAt(naive + DAY_MS, f)
  const valid = [naive - before, naive - after].filter((t) => t + offsetAt(t, f) === naive)
  // No valid candidate: a gap. Using the pre-transition offset is the same as shifting forward by the gap.
  return new Date(valid.length ? Math.max(...valid) : naive - before)
}

/** How a UTC instant reads on the wall clock of `timeZone` (seconds precision). */
export function utcToLocal(instant: Date, timeZone: string): ZonedDateTime {
  const f = zoneFormatter(timeZone)
  const ms = instant instanceof Date ? instant.getTime() : Number.NaN
  if (!Number.isFinite(ms)) throw new RangeError('Invalid instant')
  const w = wallClock(Math.floor(ms / 1000) * 1000, f)
  return { date: `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)}`, time: `${pad(w.h)}:${pad(w.mi)}:${pad(w.s)}`, weekday: w.weekday }
}
