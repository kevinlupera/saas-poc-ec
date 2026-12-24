import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ExistingAppointment, LocalBlock } from '../../domain/availability.ts'
import { localToUtc } from '../../domain/time.ts'
import { PlanLimitReachedError } from '../../domain/plan.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { BookingContext, BookingRepository, NewAppointment } from '../ports/out/booking-repository.ts'
import {
  BookingTargetNotFoundError,
  DEFAULT_BOOKING_RULES,
  InvalidBookingRequestError,
  makeBookAppointment,
  SlotTakenError,
  SlotUnavailableError,
} from './book-appointment.ts'

const ZONE = 'America/Guayaquil'
const MON = '2026-12-14'
const NOW = new Date('2026-12-01T13:00:00Z')
const at = (time: string, date = MON) => localToUtc({ date, time }, ZONE)
const local = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' })
const week = (...blocks: LocalBlock[]) => Array.from({ length: 7 }, () => blocks)

function context(over: { appointments?: ExistingAppointment[]; userId?: string | null; bufferAfterMin?: number; hours?: LocalBlock[]; suspended?: boolean } = {}): BookingContext {
  const hours = week(...(over.hours ?? [{ start: '09:00', end: '12:00' }]))
  return {
    location: { id: 'loc-1', timeZone: ZONE, hours },
    professional: { id: 'pro-1', userId: over.userId === undefined ? 'user-pro' : over.userId, hours, appointments: over.appointments ?? [] },
    service: { id: 'svc-1', durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: over.bufferAfterMin ?? 0 },
    suspended: over.suspended ?? false,
  }
}

/** In-memory repository: `contexts` are returned in order (last one repeats), `taken` answers the insert. */
function setup(contexts: BookingContext[] | 'no-professional' | 'no-service', opts: { taken?: boolean; planLimit?: boolean; suspended?: boolean; serviceGone?: boolean } = {}) {
  const inserted: NewAppointment[] = []
  let loads = 0
  const bookings: BookingRepository = {
    loadContext: async () => {
      if (contexts === 'no-professional') return { found: false, missing: 'professional' }
      if (contexts === 'no-service') return { found: false, missing: 'service' }
      return { found: true, ...contexts[Math.min(loads++, contexts.length - 1)]! }
    },
    insert: async (row) => {
      inserted.push(row)
      if (opts.suspended) return 'suspended'
      if (opts.serviceGone) return 'service_not_found'
      if (opts.planLimit) return 'plan_limit'
      return opts.taken ? 'taken' : { id: 'apt-1', status: 'confirmed', startsAt: row.startsAt, endsAt: row.endsAt }
    },
  }
  return { book: makeBookAppointment({ bookings, now: () => NOW }), inserted }
}

const input = (time: string, over: Partial<Parameters<ReturnType<typeof makeBookAppointment>>[0]> = {}) => ({
  tenantId: 't1',
  professionalId: 'pro-1',
  serviceId: 'svc-1',
  startsAt: at(time),
  actorId: 'user-1',
  ...over,
})

test('default rules until NA-16: 15-minute grid, no notice, 60 days ahead', () => {
  assert.deepEqual(DEFAULT_BOOKING_RULES, { slotIntervalMin: 15, minNoticeMin: 0, maxDaysAhead: 60 })
})

test('a free slot is booked, confirmed, with its creator and the service buffers as occupied time', async () => {
  const { book, inserted } = setup([context({ bufferAfterMin: 15 })])
  const booked = await book(input('10:00'))
  assert.deepEqual(booked, { id: 'apt-1', status: 'confirmed', locationId: 'loc-1', professionalId: 'pro-1', serviceId: 'svc-1', startsAt: at('10:00'), endsAt: at('10:30') })
  assert.equal(inserted.length, 1)
  assert.deepEqual(inserted[0], {
    tenantId: 't1',
    locationId: 'loc-1',
    professionalId: 'pro-1',
    serviceId: 'svc-1',
    startsAt: at('10:00'),
    endsAt: at('10:30'),
    occupiedFrom: at('10:00'),
    occupiedTo: at('10:45'),
    createdBy: 'user-1',
    now: NOW,
  })
})

test('outside working hours: unavailable, with alternatives, nothing inserted', async () => {
  const { book, inserted } = setup([context()])
  const err = await book(input('13:00')).catch((e: unknown) => e)
  assert.ok(err instanceof SlotUnavailableError)
  assert.equal(err.code, 'slot_unavailable')
  assert.deepEqual(err.alternatives.map((a) => local(a.startsAt)), ['11:00', '11:15', '11:30'])
  assert.equal(inserted.length, 0)
})

test('off the slot grid: 10:05 is unavailable and 10:00 and 10:15 are among the alternatives', async () => {
  const { book } = setup([context()])
  const err = await book(input('10:05')).catch((e: unknown) => e)
  assert.ok(err instanceof SlotUnavailableError)
  assert.deepEqual(err.alternatives.map((a) => local(a.startsAt)), ['09:45', '10:00', '10:15'])
})

test('a time occupied by an existing appointment and its buffers is taken, found by the re-check, nothing inserted', async () => {
  // A racing booking that re-checks after the winner committed must read like one losing on the insert.
  const taken: ExistingAppointment = { start: at('10:00'), end: at('10:30'), status: 'confirmed', bufferBeforeMin: 0, bufferAfterMin: 15 }
  const { book, inserted } = setup([context({ appointments: [taken] })])
  const err = await book(input('10:30')).catch((e: unknown) => e)
  assert.ok(err instanceof SlotTakenError)
  assert.ok(err.alternatives.length > 0)
  assert.equal(inserted.length, 0)
  await assert.doesNotReject(book(input('10:45')))
})

test('losing the race: slot taken, with the nearest alternatives from a fresh read', async () => {
  // Four 30-minute blocks: the only slots are 09:30, 10:00, 10:30 and 11:00 each day.
  const blocks = [['09:30', '10:00'], ['10:00', '10:30'], ['10:30', '11:00'], ['11:00', '11:30']].map(([start, end]) => ({ start: start!, end: end! }))
  // The winner's appointment shows up only on the second read.
  const winner: ExistingAppointment = { start: at('10:00'), end: at('10:30'), status: 'confirmed', bufferBeforeMin: 0, bufferAfterMin: 0 }
  const { book } = setup([context({ hours: blocks }), context({ hours: blocks, appointments: [winner] })], { taken: true })
  const err = await book(input('10:00')).catch((e: unknown) => e)
  assert.ok(err instanceof SlotTakenError)
  assert.equal(err.code, 'slot_taken')
  assert.equal(err.message, 'That time was just taken')
  assert.deepEqual(err.alternatives.map((a) => local(a.startsAt)), ['09:30', '10:30', '11:00'])
  assert.deepEqual(err.alternatives[0], { startsAt: at('09:30'), endsAt: at('10:00') })
})

test('a full monthly plan limit: plan_limit_reached, after the slot re-check, with nothing booked', async () => {
  const { book, inserted } = setup([context()], { planLimit: true })
  const err = await book(input('10:00')).catch((e: unknown) => e)
  assert.ok(err instanceof PlanLimitReachedError)
  assert.equal(err.code, 'plan_limit_reached')
  assert.equal(err.limit, 'maxBookingsPerMonth')
  assert.equal(inserted.length, 1)
})

test('a suspended tenant: tenant_suspended, nothing booked', async () => {
  const { book } = setup([context()], { suspended: true })
  const err = await book(input('10:00')).catch((e: unknown) => e)
  assert.ok(err instanceof TenantSuspendedError)
  assert.equal(err.code, 'tenant_suspended')
})

test('a suspended tenant asking for a taken time: tenant_suspended, not slot_taken with alternatives', async () => {
  const taken: ExistingAppointment = { start: at('10:00'), end: at('10:30'), status: 'confirmed', bufferBeforeMin: 0, bufferAfterMin: 0 }
  const { book, inserted } = setup([context({ appointments: [taken], suspended: true })])
  const err = await book(input('10:00')).catch((e: unknown) => e)
  assert.ok(err instanceof TenantSuspendedError)
  assert.equal(inserted.length, 0)
})

test('nothing nearby: still taken, with an empty list', async () => {
  // A day with room for exactly one 30-minute slot, which the winner holds.
  const only = { start: '10:00', end: '10:30' }
  const winner: ExistingAppointment = { start: at('10:00'), end: at('10:30'), status: 'confirmed', bufferBeforeMin: 0, bufferAfterMin: 0 }
  const others = Array.from({ length: 8 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 11, 14 + i)).toISOString().slice(0, 10)
    return { start: at('10:00', date), end: at('10:30', date), status: 'confirmed' as const, bufferBeforeMin: 0, bufferAfterMin: 0 }
  })
  const { book } = setup([context({ hours: [only] }), context({ hours: [only], appointments: [winner, ...others] })], { taken: true })
  const err = await book(input('10:00')).catch((e: unknown) => e)
  assert.ok(err instanceof SlotTakenError)
  assert.deepEqual(err.alternatives, [])
})

test('an unknown professional or service is not found', async () => {
  await assert.rejects(setup('no-professional').book(input('10:00')), (e: unknown) => e instanceof BookingTargetNotFoundError && e.target === 'professional')
  await assert.rejects(setup('no-service').book(input('10:00')), (e: unknown) => e instanceof BookingTargetNotFoundError && e.target === 'service')
})

test('a service removed between the read and the insert is not found', async () => {
  const { book } = setup([context()], { serviceGone: true })
  await assert.rejects(book(input('10:00')), (e) => e instanceof BookingTargetNotFoundError && e.target === 'service')
})

test('own agenda only: the professional must be linked to the caller', async () => {
  await assert.doesNotReject(setup([context()]).book(input('10:00', { onlyLinkedUserId: 'user-pro' })))
  const other = setup([context()])
  await assert.rejects(other.book(input('10:00', { onlyLinkedUserId: 'someone-else' })), ForbiddenError)
  assert.equal(other.inserted.length, 0)
  await assert.rejects(setup([context({ userId: null })]).book(input('10:00', { onlyLinkedUserId: 'user-pro' })), ForbiddenError)
})

test('a start far outside the booking window is unavailable before any read (years 9999 and 0050 used to throw a RangeError, a 500)', async () => {
  const { book } = setup('no-professional')
  for (const startsAt of [new Date('9999-12-31T23:00:00Z'), new Date(8.64e15), new Date('0050-06-01T15:00:00Z'), new Date(-8.64e15)]) {
    const err = await book(input('10:00', { startsAt })).catch((e: unknown) => e)
    assert.ok(err instanceof SlotUnavailableError, String(err))
    assert.deepEqual(err.alternatives, [])
  }
})

test('an invalid start or a missing actor is rejected before any read', async () => {
  const { book } = setup('no-professional')
  await assert.rejects(book(input('10:00', { startsAt: new Date('nope') })), InvalidBookingRequestError)
  await assert.rejects(book(input('10:00', { actorId: '' })), InvalidBookingRequestError)
})
