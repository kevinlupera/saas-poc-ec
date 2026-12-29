import { z } from 'zod'

// Weekly hours (NA-14), in the location's local time. The API checks times and overlaps in @saas/core, which names the block.

const Block = z.object({
  weekday: z.number().describe('0 = Sunday, 1 = Monday ... 6 = Saturday'),
  start: z.string().describe('HH:MM, 24-hour'),
  end: z.string().describe('HH:MM, 24-hour, after `start`; 24:00 for midnight'),
})
export type ScheduleBlockView = z.infer<typeof Block>

/** PUT /api/tenants/{tenantId}/schedule and .../professionals/{professionalId}/schedule body: the whole week. */
export const SetScheduleRequestSchema = z.object({
  blocks: z.array(Block).describe('Every block of the week: it replaces the stored one. Several per day for a split shift; a day without blocks is closed or off'),
})
export type SetScheduleRequest = z.infer<typeof SetScheduleRequestSchema>

/** GET /api/tenants/{tenantId}/schedule, and the answer to both writes. */
export const ScheduleSchema = z.object({
  timeZone: z.string().nullable().describe('IANA zone of the times; null while the business has no location'),
  blocks: z.array(Block).describe('Opening hours of the business, sorted; empty when not set'),
  professionals: z.array(z.object({ id: z.string(), name: z.string(), blocks: z.array(Block).describe('Empty when not set: they offer no time') })),
})
export type ScheduleView = z.infer<typeof ScheduleSchema>

/** The 409 body: the hours do not fit the opening hours, and where. Exactly one of the two lists has entries. */
export const ScheduleConflictSchema = z.object({
  code: z.enum(['outside_opening_hours', 'professionals_outside']),
  message: z.string(),
  /** `outside_opening_hours`: the weekdays on which the professional would be outside. */
  weekdays: z.array(z.number()),
  /** `professionals_outside`: who works outside the new opening hours, and when. */
  professionals: z.array(z.object({ id: z.string(), name: z.string(), weekdays: z.array(z.number()) })),
})
export type ScheduleConflict = z.infer<typeof ScheduleConflictSchema>
