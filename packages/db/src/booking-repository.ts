import { and, asc, eq, gt, isNull, lt, lte, notInArray, sql } from 'drizzle-orm'
import type { Db } from './index.ts'
import { appointment, appointmentStatusChange, type AppointmentStatusValue } from './appointment-schema.ts'
import { organization } from './auth-schema.ts'
import { location, professional, professionalHours, scheduleRule, service } from './scheduling-schema.ts'
import { tenantAccount } from './platform-schema.ts'
import { withTenant } from './tenant.ts'

const MINUTE = 60_000

/** Local wall-time block, as a Postgres `time` reads (`HH:MM:SS`). */
export interface HoursBlock {
  start: string
  end: string
}

export interface BookingContextRow {
  location: { id: string; timeZone: string; hours: HoursBlock[][] }
  professional: {
    id: string
    userId: string | null
    hours: HoursBlock[][]
    /** Occupying candidates overlapping the window (cancelled and no-show left out), buffers recovered from the occupied interval. */
    appointments: { start: Date; end: Date; status: AppointmentStatusValue; bufferBeforeMin: number; bufferAfterMin: number; holdExpiresAt?: Date }[]
  }
  service: { id: string; durationMin: number; bufferBeforeMin: number; bufferAfterMin: number }
  /** `tenant_account.suspended_at` is set (SA-03). The insert is refused by Postgres anyway; this answers early. */
  suspended: boolean
}

export type BookingContextResult = ({ found: true } & BookingContextRow) | { found: false; missing: 'professional' | 'service' }

export interface NewAppointmentRow {
  tenantId: string
  locationId: string
  professionalId: string
  serviceId: string
  startsAt: Date
  endsAt: Date
  occupiedFrom: Date
  occupiedTo: Date
  createdBy: string
  /** The booking's clock: holds that expired at or before it give way. */
  now: Date
}

export interface BookedAppointmentRow {
  id: string
  status: AppointmentStatusValue
  startsAt: Date
  endsAt: Date
}

/** Actor and reason of the history row written when a booking cancels an expired hold (rule 5). */
export const HOLD_EXPIRY_ACTOR = 'system:booking'
export const HOLD_EXPIRY_REASON = 'Hold expired'

const weekly = (rows: { weekday: number; startTime: string; endTime: string }[]): HoursBlock[][] => {
  const week: HoursBlock[][] = [[], [], [], [], [], [], []]
  for (const r of rows) week[r.weekday]!.push({ start: r.startTime, end: r.endTime })
  return week
}

/** SQLSTATE of a pg error, also when Drizzle wraps it in `cause`. */
const sqlState = (e: unknown): string | undefined => {
  const err = e as { code?: unknown; cause?: { code?: unknown } }
  const code = err?.cause?.code ?? err?.code
  return typeof code === 'string' ? code : undefined
}

/** Constraint named by a pg error (a plan limit raised by `plan_limit_check` names one too), also when wrapped in `cause`. */
const constraintOf = (e: unknown): string | undefined => {
  const err = e as { constraint?: unknown; cause?: { constraint?: unknown } }
  const name = err?.cause?.constraint ?? err?.constraint
  return typeof name === 'string' ? name : undefined
}

/** Driven adapter for the core `BookingRepository` port (structurally typed: db does not import core). */
export function makeBookingRepository(db: Db) {
  return {
    /** Everything the slot engine needs for one professional and service, read in one tenant transaction. */
    async loadContext(tenantId: string, professionalId: string, serviceId: string, window: { from: Date; to: Date }): Promise<BookingContextResult> {
      return withTenant(db, tenantId, async (tx) => {
        const [pro] = await tx
          .select({ id: professional.id, userId: professional.userId, locationId: location.id, timeZone: location.timeZone })
          .from(professional)
          .innerJoin(location, and(eq(location.tenantId, professional.tenantId), eq(location.id, professional.locationId)))
          // Someone who left the agenda (NA-13) is not bookable.
          .where(and(eq(professional.id, professionalId), isNull(professional.archivedAt)))
          .limit(1)
        if (!pro) return { found: false, missing: 'professional' } as const
        const [svc] = await tx
          .select({ id: service.id, durationMin: service.durationMin, bufferBeforeMin: service.bufferBeforeMin, bufferAfterMin: service.bufferAfterMin })
          .from(service)
          // An archived service (NA-06) is not bookable; a hidden one is, since every booking path today is the business's own.
          .where(and(eq(service.id, serviceId), isNull(service.archivedAt)))
          .limit(1)
        if (!svc) return { found: false, missing: 'service' } as const

        const order = (t: typeof scheduleRule | typeof professionalHours) => [asc(t.weekday), asc(t.startTime)]
        const locationHours = await tx
          .select({ weekday: scheduleRule.weekday, startTime: scheduleRule.startTime, endTime: scheduleRule.endTime })
          .from(scheduleRule)
          .where(eq(scheduleRule.locationId, pro.locationId))
          .orderBy(...order(scheduleRule))
        const proHours = await tx
          .select({ weekday: professionalHours.weekday, startTime: professionalHours.startTime, endTime: professionalHours.endTime })
          .from(professionalHours)
          .where(eq(professionalHours.professionalId, pro.id))
          .orderBy(...order(professionalHours))
        const rows = await tx
          .select({
            startsAt: appointment.startsAt,
            endsAt: appointment.endsAt,
            occupiedFrom: appointment.occupiedFrom,
            occupiedTo: appointment.occupiedTo,
            status: appointment.status,
            holdExpiresAt: appointment.holdExpiresAt,
          })
          .from(appointment)
          .where(
            and(
              eq(appointment.professionalId, pro.id),
              notInArray(appointment.status, ['cancelled', 'no_show']),
              lt(appointment.occupiedFrom, window.to),
              gt(appointment.occupiedTo, window.from),
            ),
          )

        return {
          found: true,
          location: { id: pro.locationId, timeZone: pro.timeZone, hours: weekly(locationHours) },
          professional: {
            id: pro.id,
            userId: pro.userId,
            hours: weekly(proHours),
            appointments: rows.map((r) => ({
              start: r.startsAt,
              end: r.endsAt,
              status: r.status,
              // Whole minutes for the engine; rounding up never frees time that is occupied.
              bufferBeforeMin: Math.ceil((r.startsAt.getTime() - r.occupiedFrom.getTime()) / MINUTE),
              bufferAfterMin: Math.ceil((r.occupiedTo.getTime() - r.endsAt.getTime()) / MINUTE),
              ...(r.holdExpiresAt ? { holdExpiresAt: r.holdExpiresAt } : {}),
            })),
          },
          service: svc,
          suspended: (await tx.select({ at: tenantAccount.suspendedAt }).from(tenantAccount).where(eq(tenantAccount.organizationId, tenantId)))[0]?.at != null,
        }
      })
    },

    /**
     * Creates a confirmed appointment, or answers `'taken'` when the `appointment_no_overlap` constraint rejects it
     * (SQLSTATE 23P01, or 40P01 when two conflicting inserts deadlock: a concurrent booking won). In the same transaction, holds of the professional that overlap
     * and expired at or before `now` are cancelled first, each with a history row: the constraint cannot read the
     * clock, so an expired hold would block otherwise. If the insert fails, those cancellations roll back too.
     * `'plan_limit'` when the tenant's plan allows no more appointments this month. `'suspended'` when the tenant is
     * suspended. `'service_not_found'` when the service was removed (a change of business type, NA-01) or archived (NA-06)
     * since it was read, `'professional_not_found'` when the professional left the agenda since then (NA-13).
     */
    async insert(row: NewAppointmentRow): Promise<BookedAppointmentRow | 'taken' | 'plan_limit' | 'suspended' | 'service_not_found' | 'professional_not_found'> {
      try {
        return await withTenant(db, row.tenantId, async (tx) => {
          // Before any other lock, the organization row that leaving the agenda (NA-13) takes FOR NO KEY UPDATE: this
          // booking either commits first and is counted there, or sees here that the professional left.
          await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, row.tenantId)).for('share')
          const [pro] = await tx.select({ id: professional.id }).from(professional).where(and(eq(professional.id, row.professionalId), isNull(professional.archivedAt)))
          if (!pro) return 'professional_not_found' as const
          // The same for the service: archiving or removing it (NA-06) waits for this lock.
          const [svc] = await tx.select({ id: service.id }).from(service).where(and(eq(service.id, row.serviceId), isNull(service.archivedAt))).for('share')
          if (!svc) return 'service_not_found' as const
          // Take the plan-limit lock (`plan_limit_check`, SA-07) before touching any appointment, whatever the tenant's plan, so
          // a concurrent booking that holds it never waits on a hold this transaction cancels (a deadlock that would
          // read as a false 'taken'). Always, as staff can give the tenant a booking limit while this one runs; one
          // advisory lock per tenant is cheap. Re-entrant: the trigger taking it again later is a no-op.
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('plan_limit:bookings:' || ${row.tenantId}, 0))`)
          const expired = await tx
            .update(appointment)
            .set({ status: 'cancelled' })
            .where(
              and(
                eq(appointment.professionalId, row.professionalId),
                eq(appointment.status, 'held'),
                lte(appointment.holdExpiresAt, row.now),
                sql`tstzrange(${appointment.occupiedFrom}, ${appointment.occupiedTo}, '[)') && tstzrange(${row.occupiedFrom}, ${row.occupiedTo}, '[)')`,
              ),
            )
            .returning({ id: appointment.id })
          if (expired.length) {
            await tx.insert(appointmentStatusChange).values(
              expired.map((a) => ({
                tenantId: row.tenantId,
                appointmentId: a.id,
                fromStatus: 'held' as const,
                toStatus: 'cancelled' as const,
                actorId: HOLD_EXPIRY_ACTOR,
                reason: HOLD_EXPIRY_REASON,
                changedAt: row.now,
              })),
            )
          }
          const { tenantId, locationId, professionalId, serviceId, startsAt, endsAt, occupiedFrom, occupiedTo, createdBy } = row
          const [created] = await tx
            .insert(appointment)
            .values({ tenantId, locationId, professionalId, serviceId, startsAt, endsAt, occupiedFrom, occupiedTo, createdBy, status: 'confirmed' })
            .returning({ id: appointment.id, status: appointment.status, startsAt: appointment.startsAt, endsAt: appointment.endsAt })
          return created!
        })
      } catch (e) {
        // Two conflicting inserts can each wait on the other's index entry; Postgres then aborts one with 40P01.
        // The survivor holds the time, so the aborted one lost the race like on 23P01.
        const code = sqlState(e)
        if (code === '23P01' || code === '40P01') return 'taken'
        // The tenant's plan allows no more appointments this month (`appointment_plan_limit` trigger, SA-07).
        if (code === '23514' && constraintOf(e) === 'plan_limit_bookings') return 'plan_limit'
        // Staff suspended the tenant: its data is read-only (`tenant_writable_check` trigger, SA-03).
        if (code === '23514' && constraintOf(e) === 'tenant_suspended') return 'suspended'
        throw e
      }
    },
  }
}

export type BookingRepositoryAdapter = ReturnType<typeof makeBookingRepository>
