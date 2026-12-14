import assert from 'node:assert/strict'
import { test } from 'node:test'
import { availableSlots, InvalidAvailabilityRequestError, MAX_DAYS_AHEAD_LIMIT, type AvailabilityRequest, type LocalBlock, type Slot } from './availability.ts'
import { localToUtc, utcToLocal } from './time.ts'

const GYE = 'America/Guayaquil'
const NY = 'America/New_York'
const MON = '2026-12-14' // a Monday
const TUE = '2026-12-15'

const block = (start: string, end: string): LocalBlock => ({ start, end })
const week = (...blocks: LocalBlock[]) => Array.from({ length: 7 }, () => blocks)
const at = (date: string, time: string, zone = GYE) => localToUtc({ date, time }, zone)
const day = (date: string, zone = GYE) => ({ start: at(date, '00:00', zone), end: at(date, '24:00', zone) })
/** Local `HH:MM` starts of the slots (of one professional, or all). */
const starts = (slots: Slot[], professionalId?: string, zone = GYE) =>
  slots.filter((s) => !professionalId || s.professionalId === professionalId).map((s) => utcToLocal(s.start, zone).time.slice(0, 5))

type Professional = AvailabilityRequest['professionals'][number]
const professional = (over: Partial<Professional> = {}): Professional => ({
  id: 'p1', hours: week(block('09:00', '12:00')), exceptions: [], busy: [], appointments: [], ...over,
})

/** A Monday in Guayaquil, open 09:00-12:00, 30-minute service on a 30-minute grid, booked well ahead. */
function request(over: Partial<AvailabilityRequest> = {}): AvailabilityRequest {
  return {
    timeZone: GYE,
    range: day(MON),
    now: at('2026-12-01', '08:00'),
    location: { hours: week(block('09:00', '12:00')), exceptions: [] },
    service: { durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0 },
    professionals: [professional()],
    rules: { slotIntervalMin: 30, minNoticeMin: 0, maxDaysAhead: 60 },
    ...over,
  }
}

const rejects = (req: AvailabilityRequest, field: RegExp) =>
  assert.throws(() => availableSlots(req), (e: unknown) => e instanceof InvalidAvailabilityRequestError && field.test(e.message))

// --- 1. Validation -------------------------------------------------------------------------------

test('a valid request is accepted', () => {
  assert.doesNotThrow(() => availableSlots(request()))
})
test('unknown time zone is rejected, naming it', () => {
  rejects(request({ timeZone: 'Mars/Olympus' }), /timeZone/)
})
test('duration and slot interval must be positive whole minutes', () => {
  const service = request().service
  rejects(request({ service: { ...service, durationMin: 0 } }), /durationMin/)
  rejects(request({ service: { ...service, durationMin: 12.5 } }), /durationMin/)
  rejects(request({ rules: { ...request().rules, slotIntervalMin: 0 } }), /slotIntervalMin/)
  rejects(request({ rules: { ...request().rules, slotIntervalMin: -15 } }), /slotIntervalMin/)
})
test('buffers, notice, days ahead and caps cannot be negative', () => {
  const { service, rules } = request()
  rejects(request({ service: { ...service, bufferBeforeMin: -5 } }), /bufferBeforeMin/)
  rejects(request({ service: { ...service, bufferAfterMin: -5 } }), /bufferAfterMin/)
  rejects(request({ rules: { ...rules, minNoticeMin: -1 } }), /minNoticeMin/)
  rejects(request({ rules: { ...rules, maxDaysAhead: -1 } }), /maxDaysAhead/)
  rejects(request({ rules: { ...rules, maxPerDay: -1 } }), /maxPerDay/)
  rejects(request({ rules: { ...rules, maxPerClient: -1 } }), /maxPerClient/)
})
test('a range that ends at or before it starts is rejected', () => {
  rejects(request({ range: { start: at(TUE, '00:00'), end: at(MON, '00:00') } }), /range/)
  rejects(request({ range: { start: at(MON, '09:00'), end: at(MON, '09:00') } }), /range/)
})
test('weekly hours missing a day are rejected with a validation error, not a crash', () => {
  rejects(request({ location: { hours: week(block('09:00', '12:00')).slice(0, 6), exceptions: [] } }), /location\.hours/)
  rejects(request({ professionals: [professional({ hours: week().slice(0, 6) })] }), /professionals\[0\]\.hours/)
})
test('malformed times and dates are rejected; a block may end at 24:00', () => {
  rejects(request({ location: { hours: week(block('09:00', '25:00')), exceptions: [] } }), /location\.hours/)
  rejects(request({ location: { hours: week(block('9:00', '12:00')), exceptions: [] } }), /location\.hours/)
  rejects(request({ location: { hours: week(), exceptions: [{ date: '2026-02-30', blocks: [] }] } }), /location\.exceptions/)
  assert.doesNotThrow(() => availableSlots(request({ location: { hours: week(block('20:00', '24:00')), exceptions: [] } })))
})
test('a block that does not start before it ends is rejected (compared as times, not strings)', () => {
  rejects(request({ location: { hours: week(block('12:00', '09:00')), exceptions: [] } }), /location\.hours/)
  rejects(request({ professionals: [professional({ hours: week(block('10:00', '10:00')) })] }), /professionals\[0\]\.hours/)
})
test('two exceptions for the same date are rejected', () => {
  const twice = [{ date: MON, blocks: [] }, { date: MON, blocks: [block('09:00', '10:00')] }]
  rejects(request({ location: { hours: week(), exceptions: twice } }), /location\.exceptions/)
  rejects(request({ professionals: [professional({ exceptions: twice })] }), /professionals\[0\]\.exceptions/)
})
test('an empty resource list for a required kind is valid', () => {
  const service = { ...request().service, requiredResources: [{ kind: 'room', resources: [] }] }
  assert.doesNotThrow(() => availableSlots(request({ service })))
})

// --- 2. Working time, grid, exceptions, DST --------------------------------------------------------

test('open day with one professional: 09:00-11:30 local, 30 minutes each, in UTC', () => {
  const slots = availableSlots(request())
  assert.deepEqual(starts(slots), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'])
  assert.equal(slots[0]?.start.toISOString(), '2026-12-14T14:00:00.000Z')
  assert.equal(slots[5]?.start.toISOString(), '2026-12-14T16:30:00.000Z')
  for (const s of slots) assert.equal(s.end.getTime() - s.start.getTime(), 30 * 60_000)
})
test('split shift: no slot occupies the gap between blocks', () => {
  const slots = availableSlots(request({
    location: { hours: week(block('08:00', '20:00')), exceptions: [] },
    professionals: [professional({ hours: week(block('09:00', '13:00'), block('15:00', '19:00')) })],
  }))
  const gap = { start: at(MON, '13:00').getTime(), end: at(MON, '15:00').getTime() }
  assert.ok(slots.every((s) => s.end.getTime() <= gap.start || s.start.getTime() >= gap.end))
  assert.ok(starts(slots).includes('12:30') && starts(slots).includes('15:00'))
})
test('professional hours wider than the location: slots stay inside the location hours', () => {
  const slots = availableSlots(request({
    location: { hours: week(block('09:00', '18:00')), exceptions: [] },
    professionals: [professional({ hours: week(block('07:00', '21:00')) })],
  }))
  assert.equal(starts(slots)[0], '09:00')
  assert.equal(starts(slots).at(-1), '17:30')
})
test('closed weekday: no slots', () => {
  const hours = week(block('09:00', '12:00')).map((d, i) => (i === 1 ? [] : d))
  assert.deepEqual(availableSlots(request({ location: { hours, exceptions: [] } })), [])
})
test('slot interval: a 45-minute service on a 30-minute grid in 09:00-11:00', () => {
  const hours = week(block('09:00', '11:00'))
  const slots = availableSlots(request({
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
    service: { durationMin: 45, bufferBeforeMin: 0, bufferAfterMin: 0 },
  }))
  assert.deepEqual(starts(slots), ['09:00', '09:30', '10:00'])
})
test('grid anchor: a buffer before discards 09:00 without shifting the grid', () => {
  const hours = week(block('09:00', '11:00'))
  const slots = availableSlots(request({
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
    service: { durationMin: 30, bufferBeforeMin: 10, bufferAfterMin: 0 },
  }))
  assert.deepEqual(starts(slots), ['09:30', '10:00', '10:30'])
})
test('range edges: slots start at or after the range start and before the range end', () => {
  const slots = availableSlots(request({ range: { start: at(MON, '09:45'), end: at(MON, '11:15') } }))
  assert.deepEqual(starts(slots), ['10:00', '10:30', '11:00'])
})
test('several professionals: one slot per professional, sorted by start then professional id', () => {
  const slots = availableSlots(request({
    professionals: [professional({ id: 'p2', hours: week(block('10:00', '12:00')) }), professional({ id: 'p1' })],
  }))
  assert.deepEqual(starts(slots, 'p1'), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'])
  assert.deepEqual(starts(slots, 'p2'), ['10:00', '10:30', '11:00', '11:30'])
  const tenOClock = slots.filter((s) => s.start.getTime() === at(MON, '10:00').getTime()).map((s) => s.professionalId)
  assert.deepEqual(tenOClock, ['p1', 'p2'])
  for (let i = 1; i < slots.length; i++) {
    const [a, b] = [slots[i - 1]!, slots[i]!]
    assert.ok(a.start < b.start || (a.start.getTime() === b.start.getTime() && a.professionalId < b.professionalId))
  }
})
test('the same input always gives the same slots', () => {
  const req = request({ professionals: [professional({ id: 'p2' }), professional({ id: 'p1' })] })
  assert.deepEqual(availableSlots(req), availableSlots(req))
})
test('holiday: a location exception without blocks closes the date for everyone', () => {
  const slots = availableSlots(request({
    location: { hours: week(block('09:00', '12:00')), exceptions: [{ date: MON, blocks: [] }] },
    professionals: [professional({ id: 'p1' }), professional({ id: 'p2' })],
  }))
  assert.deepEqual(slots, [])
})
test('professional on vacation: only that professional loses the date', () => {
  const slots = availableSlots(request({
    professionals: [professional({ id: 'p1', exceptions: [{ date: MON, blocks: [] }] }), professional({ id: 'p2' })],
  }))
  assert.deepEqual(starts(slots, 'p1'), [])
  assert.equal(starts(slots, 'p2').length, 6)
})
test('special schedule for one day replaces the weekly hours of that date only', () => {
  const slots = availableSlots(request({
    range: { start: at(MON, '00:00'), end: at(TUE, '24:00') },
    location: { hours: week(block('09:00', '18:00')), exceptions: [{ date: MON, blocks: [block('09:00', '13:00')] }] },
    professionals: [professional({ hours: week(block('09:00', '18:00')) })],
  }))
  const monday = slots.filter((s) => utcToLocal(s.start, GYE).date === MON)
  const tuesday = slots.filter((s) => utcToLocal(s.start, GYE).date === TUE)
  assert.equal(starts(monday).at(-1), '12:30')
  assert.equal(starts(tuesday).at(-1), '17:30')
})
test('spring-forward day: the missing hour is skipped and no instant repeats', () => {
  const date = '2026-03-08' // New York jumps from 02:00 to 03:00
  const hours = week(block('01:00', '05:00'))
  const slots = availableSlots(request({
    timeZone: NY, range: day(date, NY), now: at('2026-03-01', '08:00', NY),
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
  }))
  assert.deepEqual(starts(slots, undefined, NY), ['01:00', '01:30', '03:00', '03:30', '04:00', '04:30'])
  assert.equal(new Set(slots.map((s) => s.start.getTime())).size, slots.length)
})
test('fall-back day: the repeated hour gives distinct instants, none duplicated', () => {
  const date = '2026-11-01' // New York repeats 01:00-02:00
  const hours = week(block('00:00', '03:00'))
  const slots = availableSlots(request({
    timeZone: NY, range: day(date, NY), now: at('2026-10-25', '08:00', NY),
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
  }))
  assert.deepEqual(starts(slots, undefined, NY), ['00:00', '00:30', '01:00', '01:30', '01:00', '01:30', '02:00', '02:30'])
  assert.equal(new Set(slots.map((s) => s.start.getTime())).size, slots.length)
})
test('Guayaquil has no daylight saving: local maps to UTC at -05:00 all year', () => {
  for (const date of ['2026-03-09', '2026-07-06', '2026-11-02']) { // Mondays
    const [first] = availableSlots(request({ range: day(date), now: at(date, '00:00') }))
    assert.equal(first?.start.toISOString(), `${date}T14:00:00.000Z`)
  }
})

// --- 3. Occupation, buffers, resources -------------------------------------------------------------

type Appointment = Professional['appointments'][number]
const appointment = (start: string, end: string, over: Partial<Appointment> = {}): Appointment => ({
  start: at(MON, start), end: at(MON, end), status: 'confirmed', bufferBeforeMin: 0, bufferAfterMin: 0, ...over,
})
const withAppointments = (appointments: Appointment[], over: Partial<AvailabilityRequest> = {}) =>
  availableSlots(request({ professionals: [professional({ appointments })], ...over }))
const every15 = { ...request().rules, slotIntervalMin: 15 }

test('an existing appointment occupies its time plus its own buffers', () => {
  const slots = withAppointments([appointment('10:00', '10:30', { bufferAfterMin: 10 })], { rules: every15 })
  const offered = starts(slots)
  assert.ok(offered.includes('09:30') && offered.includes('10:45'))
  for (const t of ['09:45', '10:00', '10:15', '10:30']) assert.ok(!offered.includes(t), t)
})
test('back-to-back: a slot may start when the previous appointment ends', () => {
  assert.ok(starts(withAppointments([appointment('09:30', '10:00')])).includes('10:00'))
})
test('cancelled and no-show appointments free their time', () => {
  for (const status of ['cancelled', 'no_show'] as const) {
    assert.ok(starts(withAppointments([appointment('10:00', '10:30', { status })])).includes('10:00'), status)
  }
})
test('an expired hold frees its time; a live hold (or one without expiry) keeps it', () => {
  const now = request().now
  const expired = appointment('10:00', '10:30', { status: 'held', holdExpiresAt: now })
  const live = appointment('10:00', '10:30', { status: 'held', holdExpiresAt: new Date(now.getTime() + 60_000) })
  const open = appointment('10:00', '10:30', { status: 'held' })
  assert.ok(starts(withAppointments([expired])).includes('10:00'))
  assert.ok(!starts(withAppointments([live])).includes('10:00'))
  assert.ok(!starts(withAppointments([open])).includes('10:00'))
})
test('every occupying status keeps its time', () => {
  for (const status of ['pending', 'confirmed', 'arrived', 'in_progress', 'completed'] as const) {
    assert.ok(!starts(withAppointments([appointment('10:00', '10:30', { status })])).includes('10:00'), status)
  }
})
test('blocks and external events: no overlapping slot, and slots reveal nothing about them', () => {
  const busy = [{ start: at(MON, '10:00'), end: at(MON, '11:00') }]
  const slots = availableSlots(request({ professionals: [professional({ busy })] }))
  assert.deepEqual(starts(slots), ['09:00', '09:30', '11:00', '11:30'])
  for (const s of slots) assert.deepEqual(Object.keys(s).sort(), ['end', 'professionalId', 'start'])
})
test('buffer before at opening time: the first slot is 09:10 on a 10-minute grid', () => {
  const slots = availableSlots(request({
    service: { durationMin: 30, bufferBeforeMin: 10, bufferAfterMin: 0 },
    rules: { ...request().rules, slotIntervalMin: 10 },
  }))
  assert.equal(starts(slots)[0], '09:10')
})
test('buffer after at closing time: the last slot leaves room for it', () => {
  const hours = week(block('09:00', '18:00'))
  const slots = availableSlots(request({
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
    service: { durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 15 }, rules: every15,
  }))
  assert.equal(starts(slots).at(-1), '17:15')
})
test('the requested service buffers cannot overlap existing occupation', () => {
  const slots = availableSlots(request({
    professionals: [professional({ appointments: [appointment('10:30', '11:00')] })],
    service: { durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 15 }, rules: every15,
  }))
  assert.ok(!starts(slots).includes('10:00')) // its buffer would run into 10:30
  assert.ok(starts(slots).includes('09:45'))
})

const rooms = (...busy: (Interval[])[]) => busy.map((b, i) => ({ id: `r${i + 1}`, busy: b }))
type Interval = { start: Date; end: Date }
const tenToEleven = [{ start: at(MON, '10:00'), end: at(MON, '11:00') }]
const needing = (resources: ReturnType<typeof rooms>) => ({ ...request().service, requiredResources: [{ kind: 'room', resources }] })

test('required resources: one free room is enough', () => {
  assert.ok(starts(availableSlots(request({ service: needing(rooms(tenToEleven, [])) }))).includes('10:00'))
})
test('required resources: no slot while every room is busy', () => {
  const slots = availableSlots(request({ service: needing(rooms(tenToEleven, tenToEleven)) }))
  assert.deepEqual(starts(slots), ['09:00', '09:30', '11:00', '11:30'])
})
test('required resources: no room of the kind means no slots, not an error', () => {
  assert.deepEqual(availableSlots(request({ service: needing([]) })), [])
})
test('required resources: every kind needs a free unit', () => {
  const service = { ...request().service, requiredResources: [{ kind: 'room', resources: rooms([]) }, { kind: 'chair', resources: rooms(tenToEleven) }] }
  assert.deepEqual(starts(availableSlots(request({ service }))), ['09:00', '09:30', '11:00', '11:30'])
})

// --- 4. Booking window and caps --------------------------------------------------------------------

test('minimum notice: nothing starts before now + notice', () => {
  const hours = week(block('09:00', '18:00'))
  const slots = availableSlots(request({
    now: at(MON, '09:10'), location: { hours, exceptions: [] }, professionals: [professional({ hours })],
    rules: { ...request().rules, minNoticeMin: 120 },
  }))
  assert.equal(starts(slots)[0], '11:30') // first grid step at or after 11:10
})
test('maximum days ahead ends at the end of the local date, not 7 x 24 h from now', () => {
  const slots = availableSlots(request({
    now: at(MON, '21:00'), range: { start: at(MON, '00:00'), end: at('2026-12-24', '00:00') },
    rules: { ...request().rules, maxDaysAhead: 7 },
  }))
  const dates = [...new Set(slots.map((s) => utcToLocal(s.start, GYE).date))]
  assert.equal(dates.at(-1), '2026-12-21') // the following Monday, morning slots included
  assert.deepEqual(starts(slots.filter((s) => utcToLocal(s.start, GYE).date === '2026-12-21')), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'])
})
test('past times: nothing starts before now, even without notice', () => {
  assert.deepEqual(starts(availableSlots(request({ now: at(MON, '10:00') }))), ['10:00', '10:30', '11:00', '11:30'])
})
test('a range ending at local midnight yields nothing on the next date', () => {
  const hours = week(block('00:00', '01:00'))
  const slots = availableSlots(request({ location: { hours, exceptions: [] }, professionals: [professional({ hours })] }))
  assert.deepEqual(slots.map((s) => utcToLocal(s.start, GYE).date), [MON, MON])
})
test('maximum days ahead of 0 means today only', () => {
  const slots = availableSlots(request({
    now: at(MON, '08:00'), range: { start: at(MON, '00:00'), end: at(TUE, '24:00') }, rules: { ...request().rules, maxDaysAhead: 0 },
  }))
  assert.ok(slots.length > 0 && slots.every((s) => utcToLocal(s.start, GYE).date === MON))
})

const outside = (n: number, status: Appointment['status'] = 'confirmed', date = MON) =>
  Array.from({ length: n }, (_, i) => ({ ...appointment('13:00', '13:10', { status }), start: at(date, `13:${String(i * 5).padStart(2, '0')}`), end: at(date, `13:${String(i * 5 + 5).padStart(2, '0')}`) }))
const capped = (appointments: Appointment[]) =>
  availableSlots(request({
    range: { start: at(MON, '00:00'), end: at(TUE, '24:00') },
    professionals: [professional({ appointments })], rules: { ...request().rules, maxPerDay: 8 },
  }))

test('daily cap: a professional with the maximum on a date gets no more slots that date', () => {
  const slots = capped(outside(8))
  assert.ok(slots.every((s) => utcToLocal(s.start, GYE).date === TUE))
  assert.equal(slots.length, 6)
})
test('daily cap: cancelled, no-show and expired holds do not count', () => {
  const free = [...outside(7), ...outside(3, 'cancelled'), ...outside(1, 'no_show'), { ...outside(1, 'held')[0]!, holdExpiresAt: request().now }]
  assert.ok(capped(free).some((s) => utcToLocal(s.start, GYE).date === MON))
})
test('daily cap counts by the local start date', () => {
  assert.equal(capped(outside(8, 'confirmed', TUE)).filter((s) => utcToLocal(s.start, GYE).date === MON).length, 6)
})
test('client cap: a client at the maximum gets no slots', () => {
  const rules = { ...request().rules, maxPerClient: 2 }
  assert.deepEqual(availableSlots(request({ rules, client: { upcomingAppointments: 2 } })), [])
  assert.equal(availableSlots(request({ rules, client: { upcomingAppointments: 1 } })).length, 6)
})
test('no client context: the client cap does not apply', () => {
  assert.equal(availableSlots(request({ rules: { ...request().rules, maxPerClient: 2 } })).length, 6)
})

// --- 5. Response time ------------------------------------------------------------------------------

test('a month for one professional takes under 300 ms at p95', (t) => {
  const two = [block('09:00', '13:00'), block('15:00', '19:00')]
  const hours = [[], two, two, two, two, two, two] // closed on Sunday
  const dates = Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
  const workdays = dates.filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0)
  // ~200 appointments: 8 a working day at the start of each hour, with buffers.
  const appointments: Appointment[] = workdays.flatMap((date) =>
    ['09', '10', '11', '12', '15', '16', '17', '18'].map((h) => ({
      start: at(date, `${h}:00`), end: at(date, `${h}:30`), status: 'confirmed' as const, bufferBeforeMin: 5, bufferAfterMin: 10,
    })),
  ).slice(0, 200)
  const weeklyMeeting = dates.filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 3).map((d) => ({ start: at(d, '15:00'), end: at(d, '16:00') }))
  const month = request({
    now: at('2026-11-30', '08:00'),
    range: { start: at('2026-12-01', '00:00'), end: at('2026-12-31', '24:00') },
    location: { hours, exceptions: [{ date: '2026-12-25', blocks: [] }, { date: '2026-12-24', blocks: [block('09:00', '13:00')] }] },
    service: { durationMin: 30, bufferBeforeMin: 5, bufferAfterMin: 10 },
    professionals: [professional({ hours, exceptions: [{ date: '2026-12-31', blocks: [] }], busy: weeklyMeeting, appointments })],
    rules: { slotIntervalMin: 15, minNoticeMin: 60, maxDaysAhead: 60, maxPerDay: 12 },
  })
  assert.equal(appointments.length, 200)
  assert.ok(availableSlots(month).length > 0) // warm-up, and a non-trivial result
  const times: number[] = []
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now()
    availableSlots(month)
    times.push(performance.now() - t0)
  }
  const p95 = times.sort((a, b) => a - b)[Math.ceil(0.95 * times.length) - 1]!
  t.diagnostic(`p95 = ${p95.toFixed(2)} ms over ${times.length} runs`)
  assert.ok(p95 < 300, `p95 was ${p95.toFixed(1)} ms`)
})

// --- Review fixes ----------------------------------------------------------------------------------

const HAV = 'America/Havana' // 2026-11-01: 01:00 CDT -> 00:00 CST, so 00:00-01:00 happens twice

test('24:00 ends the date at the earlier midnight when a zone repeats it (Havana falls back at 00:00)', () => {
  const hours = week(block('23:00', '24:00'))
  const slots = availableSlots(request({
    timeZone: HAV, now: at('2026-10-25', '08:00', HAV),
    range: { start: at('2026-10-31', '00:00', HAV), end: at('2026-11-01', '12:00', HAV) },
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
  }))
  const local = slots.map((s) => `${utcToLocal(s.start, HAV).date} ${utcToLocal(s.start, HAV).time.slice(0, 5)}`)
  assert.deepEqual(local, ['2026-10-31 23:00', '2026-10-31 23:30'])
})
test('maximum days ahead also ends at the earlier midnight', () => {
  const hours = week(block('00:00', '24:00'))
  const slots = availableSlots(request({
    timeZone: HAV, now: at('2026-10-31', '22:00', HAV), range: { start: at('2026-10-31', '00:00', HAV), end: at('2026-11-02', '00:00', HAV) },
    location: { hours, exceptions: [] }, professionals: [professional({ hours })], rules: { ...request().rules, maxDaysAhead: 0 },
  }))
  const firstMidnight = new Date('2026-11-01T04:00:00Z').getTime()
  assert.ok(slots.length > 0 && slots.every((s) => s.start.getTime() < firstMidnight))
})
test('missing lists, a null client and repeated professionals are validation errors, not crashes', () => {
  const p = professional()
  const service = request().service
  rejects(request({ professionals: [{ ...p, busy: undefined as never }] }), /professionals\[0\]\.busy/)
  rejects(request({ professionals: [{ ...p, appointments: undefined as never }] }), /professionals\[0\]\.appointments/)
  rejects(request({ service: { ...service, requiredResources: 'room' as never } }), /requiredResources/)
  rejects(request({ service: { ...service, requiredResources: [{ kind: 'room', resources: [{ id: 'r1', busy: undefined as never }] }] } }), /resources\[0\]\.busy/)
  rejects(request({ professionals: [professional(), professional()] }), /professionals\[1\]\.id/)
  assert.equal(availableSlots(request({ client: null as never, rules: { ...request().rules, maxPerClient: 0 } })).length, 6)
})
test('block times may carry fractions of a second, as a Postgres time column returns them', () => {
  const hours = week(block('09:00:00.000000', '12:00:00.5'))
  assert.equal(availableSlots(request({ location: { hours, exceptions: [] }, professionals: [professional({ hours })] })).length, 6)
})

// --- Daylight-saving block edges and input bounds (PR review) ------------------------------------

const dstDay = (date: string, zone: string, from: string, to: string, now: string) => {
  const hours = week(block(from, to))
  return availableSlots(request({
    timeZone: zone, range: day(date, zone), now: at(now, '08:00', zone),
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
  }))
}

test('a block ending inside a spring-forward gap ends at the jump, not an hour later', () => {
  assert.deepEqual(starts(dstDay('2026-03-08', NY, '01:00', '02:30', '2026-03-01'), undefined, NY), ['01:00', '01:30'])
})
test('a block lying wholly inside a spring-forward gap yields no slots', () => {
  assert.deepEqual(dstDay('2026-03-08', NY, '02:00', '02:30', '2026-03-01'), [])
})
test('a block starting inside a fall-back hour keeps both passes of it', () => {
  const slots = dstDay('2026-11-01', NY, '01:00', '03:00', '2026-10-25')
  assert.deepEqual(starts(slots, undefined, NY), ['01:00', '01:30', '01:00', '01:30', '02:00', '02:30'])
  assert.equal(slots[0]!.start.toISOString(), '2026-11-01T05:00:00.000Z')
})
test('a date starting at a repeated midnight starts where the previous date ended (Havana)', () => {
  const hours = week(block('00:00', '01:00'))
  const slots = availableSlots(request({
    timeZone: HAV, now: at('2026-10-25', '08:00', HAV), range: { start: at('2026-10-31', '12:00', HAV), end: at('2026-11-01', '12:00', HAV) },
    location: { hours, exceptions: [] }, professionals: [professional({ hours })],
  }))
  assert.equal(slots[0]!.start.toISOString(), '2026-11-01T04:00:00.000Z')
  assert.equal(new Set(slots.map((s) => s.start.getTime())).size, slots.length)
})
test('maximum days ahead is bounded, so a huge value is a validation error, not a RangeError', () => {
  rejects(request({ rules: { ...request().rules, maxDaysAhead: 1e9 } }), /rules\.maxDaysAhead/)
  assert.doesNotThrow(() => availableSlots(request({ rules: { ...request().rules, maxDaysAhead: MAX_DAYS_AHEAD_LIMIT } })))
})
test('an unknown appointment status is rejected instead of occupying time forever', () => {
  rejects(request({ professionals: [professional({ appointments: [appointment('10:00', '10:30', { status: 'canceled' as never })] })] }), /appointments\[0\]\.status/)
})
