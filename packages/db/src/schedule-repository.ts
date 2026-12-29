import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { Db } from './index.ts'
import { professional, professionalHours, scheduleRule } from './scheduling-schema.ts'
import { ensureLocation, firstLocation, lockBusiness, withinPlan } from './team-repository.ts'
import { withTenant, type Tx } from './tenant.ts'

/** Local wall time of the location, `HH:MM`. */
export interface ScheduleBlockRow {
  weekday: number
  start: string
  end: string
}

export interface ScheduleRow {
  timeZone: string | null
  blocks: ScheduleBlockRow[]
  professionals: { id: string; name: string; userId: string | null; blocks: ScheduleBlockRow[] }[]
}

/** Core's rule, given by the composition root: db does not import core. */
export interface ScheduleRules {
  weekdaysOutside: (hours: readonly ScheduleBlockRow[], opening: readonly ScheduleBlockRow[]) => number[]
}

// Postgres reads a `time` as HH:MM:SS; every write is in whole minutes.
const toBlock = (r: { weekday: number; startTime: string; endTime: string }): ScheduleBlockRow => ({ weekday: r.weekday, start: r.startTime.slice(0, 5), end: r.endTime.slice(0, 5) })

async function openingOf(tx: Tx, tenantId: string, locationId: string): Promise<ScheduleBlockRow[]> {
  const rows = await tx
    .select({ weekday: scheduleRule.weekday, startTime: scheduleRule.startTime, endTime: scheduleRule.endTime })
    .from(scheduleRule)
    .where(and(eq(scheduleRule.tenantId, tenantId), eq(scheduleRule.locationId, locationId)))
    .orderBy(asc(scheduleRule.weekday), asc(scheduleRule.startTime))
  return rows.map(toBlock)
}

/** The location's professionals with their hours, archived ones included. */
async function professionalsOf(tx: Tx, tenantId: string, locationId: string) {
  const rows = await tx
    .select({ id: professional.id, name: professional.name, userId: professional.userId, archivedAt: professional.archivedAt })
    .from(professional)
    .where(and(eq(professional.tenantId, tenantId), eq(professional.locationId, locationId)))
    .orderBy(asc(professional.name), asc(professional.id))
  const hours = await tx
    .select({ professionalId: professionalHours.professionalId, weekday: professionalHours.weekday, startTime: professionalHours.startTime, endTime: professionalHours.endTime })
    .from(professionalHours)
    .where(eq(professionalHours.tenantId, tenantId))
    .orderBy(asc(professionalHours.weekday), asc(professionalHours.startTime))
  return rows.map((p) => ({ ...p, blocks: hours.filter((h) => h.professionalId === p.id).map(toBlock) }))
}

async function read(tx: Tx, tenantId: string): Promise<ScheduleRow> {
  const place = await firstLocation(tx, tenantId)
  if (!place) return { timeZone: null, blocks: [], professionals: [] }
  const active = (await professionalsOf(tx, tenantId, place.id)).filter((p) => !p.archivedAt)
  return { timeZone: place.timeZone, blocks: await openingOf(tx, tenantId, place.id), professionals: active.map(({ id, name, userId, blocks }) => ({ id, name, userId, blocks })) }
}

/** Driven adapter for the core `ScheduleStore` port (NA-14; structurally typed: db does not import core). */
export function makeScheduleRepository(db: Db, { weekdaysOutside }: ScheduleRules) {
  /** Runs a write under the business's lock, so a professional's hours and the opening hours never change at once. */
  const write = <T>(tenantId: string, run: (tx: Tx) => Promise<T>): Promise<T | 'suspended'> =>
    withTenant(db, tenantId, async (tx) => {
      const business = await lockBusiness(tx, tenantId)
      // Read here too: a week that was and stays empty writes no row for the Postgres guard (SA-03) to refuse.
      if (business?.suspended) return 'suspended' as const
      return run(tx)
    })

  return {
    async get(tenantId: string): Promise<ScheduleRow> {
      return withTenant(db, tenantId, (tx) => read(tx, tenantId))
    },

    async setOpening(tenantId: string, blocks: ScheduleBlockRow[]) {
      return withinPlan(() =>
        write(tenantId, async (tx) => {
          const { id: locationId } = await ensureLocation(tx, tenantId)
          const misfits = (await professionalsOf(tx, tenantId, locationId)).flatMap((p) => {
            const weekdays = weekdaysOutside(p.blocks, blocks)
            return weekdays.length ? [{ id: p.id, name: p.name, weekdays, archived: p.archivedAt !== null }] : []
          })
          const outside = misfits.filter((p) => !p.archived).map(({ id, name, weekdays }) => ({ id, name, weekdays }))
          if (outside.length) return { outside }
          // Nobody can edit an archived professional (NA-13), so theirs are dropped: they come back without hours, not outside.
          if (misfits.length) await tx.delete(professionalHours).where(and(eq(professionalHours.tenantId, tenantId), inArray(professionalHours.professionalId, misfits.map((p) => p.id))))
          await tx.delete(scheduleRule).where(and(eq(scheduleRule.tenantId, tenantId), eq(scheduleRule.locationId, locationId)))
          if (blocks.length) await tx.insert(scheduleRule).values(blocks.map((b) => ({ tenantId, locationId, weekday: b.weekday, startTime: b.start, endTime: b.end })))
          return read(tx, tenantId)
        }),
      )
    },

    async setProfessional(tenantId: string, professionalId: string, blocks: ScheduleBlockRow[]) {
      return write(tenantId, async (tx) => {
        const [pro] = await tx
          .select({ locationId: professional.locationId })
          .from(professional)
          .where(and(eq(professional.tenantId, tenantId), eq(professional.id, professionalId), isNull(professional.archivedAt)))
        if (!pro) return 'not_found' as const
        const outsideWeekdays = weekdaysOutside(blocks, await openingOf(tx, tenantId, pro.locationId))
        if (outsideWeekdays.length) return { outsideWeekdays }
        await tx.delete(professionalHours).where(and(eq(professionalHours.tenantId, tenantId), eq(professionalHours.professionalId, professionalId)))
        if (blocks.length) await tx.insert(professionalHours).values(blocks.map((b) => ({ tenantId, professionalId, weekday: b.weekday, startTime: b.start, endTime: b.end })))
        return read(tx, tenantId)
      })
    },
  }
}

export type ScheduleRepositoryAdapter = ReturnType<typeof makeScheduleRepository>
