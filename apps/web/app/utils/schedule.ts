// Weekly hours on screen (NA-14).
import type { ScheduleBlockView } from '@saas/shared'

/** Monday first, as calendars show it here; the value is the API's weekday (0 = Sunday). */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const
export const WEEKDAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'] as const

/** "lunes, sábado", in calendar order. */
export const weekdaysText = (days: number[]) => WEEKDAYS.filter((d) => days.includes(d)).map((d) => WEEKDAY_NAMES[d].toLowerCase()).join(', ')

/** "09:00–13:00 y 15:00–19:00", or "" for a day without blocks. */
export const dayText = (blocks: ScheduleBlockView[], weekday: number) =>
  blocks.filter((b) => b.weekday === weekday).map((b) => `${b.start}–${b.end}`).join(' y ')

/** A time input has no 24:00: an end at 00:00 is the end of the day. */
export const endToInput = (end: string) => (end === '24:00' ? '00:00' : end)
export const endFromInput = (end: string) => (end === '00:00' ? '24:00' : end)

/** What is wrong with a day's blocks (as the inputs hold them), or "". */
export function dayError(blocks: { start: string; end: string }[]) {
  if (blocks.some((b) => !b.start || !b.end)) return 'Completa la hora de inicio y de fin.'
  const sorted = blocks.map((b) => ({ start: b.start, end: endFromInput(b.end) })).sort((a, b) => (a.start < b.start ? -1 : 1))
  if (sorted.some((b) => b.start >= b.end)) return 'Cada bloque debe terminar después de empezar.'
  if (sorted.some((b, i) => i > 0 && b.start < sorted[i - 1]!.end)) return 'Los bloques se cruzan.'
  return ''
}
