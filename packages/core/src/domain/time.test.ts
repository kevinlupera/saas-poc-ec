import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_TIME_ZONE, isValidTimeZone, localToUtc, utcToLocal } from './time.ts'

const NY = 'America/New_York'
const GYE = 'America/Guayaquil'

test('the default location time zone is America/Guayaquil', () => {
  assert.equal(DEFAULT_TIME_ZONE, GYE)
})

test('Guayaquil has no DST: UTC-5 all year, both ways', () => {
  assert.equal(localToUtc({ date: '2026-03-08', time: '02:30' }, GYE).toISOString(), '2026-03-08T07:30:00.000Z')
  assert.equal(localToUtc({ date: '2026-07-01', time: '09:00:00' }, GYE).toISOString(), '2026-07-01T14:00:00.000Z')
  assert.deepEqual(utcToLocal(new Date('2026-07-01T14:00:00Z'), GYE), { date: '2026-07-01', time: '09:00:00', weekday: 3 })
})

test('UTC -> local follows the DST switch of the zone', () => {
  assert.equal(utcToLocal(new Date('2026-03-08T06:59:59Z'), NY).time, '01:59:59')
  assert.equal(utcToLocal(new Date('2026-03-08T07:00:00Z'), NY).time, '03:00:00')
  assert.equal(utcToLocal(new Date('2026-11-01T05:30:00Z'), NY).time, '01:30:00')
  assert.equal(utcToLocal(new Date('2026-11-01T06:30:00Z'), NY).time, '01:30:00')
})

test('DST gap: a nonexistent local time moves forward by the gap', () => {
  // 02:30 does not exist in New York on 2026-03-08 (02:00 EST jumps to 03:00 EDT): it becomes 03:30 EDT.
  const instant = localToUtc({ date: '2026-03-08', time: '02:30' }, NY)
  assert.equal(instant.toISOString(), '2026-03-08T07:30:00.000Z')
  assert.deepEqual(utcToLocal(instant, NY), { date: '2026-03-08', time: '03:30:00', weekday: 0 })
})

test('DST overlap: an ambiguous local time resolves to the later instant, as Postgres does', () => {
  // 01:30 happens twice in New York on 2026-11-01: 05:30Z (EDT) and 06:30Z (EST). The later one wins,
  // the same as `timestamp '2026-11-01 01:30' at time zone 'America/New_York'`.
  assert.equal(localToUtc({ date: '2026-11-01', time: '01:30' }, NY).toISOString(), '2026-11-01T06:30:00.000Z')
  // Unambiguous times on either side of the overlap keep their own offset.
  assert.equal(localToUtc({ date: '2026-11-01', time: '00:30' }, NY).toISOString(), '2026-11-01T04:30:00.000Z')
  assert.equal(localToUtc({ date: '2026-11-01', time: '02:30' }, NY).toISOString(), '2026-11-01T07:30:00.000Z')
})

test('zone change of a location: the same local rule maps to a new instant, stored instants do not move', () => {
  const rule = { date: '2026-03-09', time: '09:00' } // Monday 09:00, local time of the location
  assert.equal(localToUtc(rule, GYE).toISOString(), '2026-03-09T14:00:00.000Z')
  assert.equal(localToUtc(rule, NY).toISOString(), '2026-03-09T13:00:00.000Z')
  const stored = new Date('2026-03-09T14:00:00Z') // booked while the location was in Guayaquil
  assert.equal(utcToLocal(stored, GYE).time, '09:00:00')
  assert.equal(utcToLocal(stored, NY).time, '10:00:00')
})

test('every value of a Postgres `time` column converts: 24:00 and fractions of a second', () => {
  // 24:00 is how a rule says "closes at midnight": 00:00 of the next day.
  for (const time of ['24:00', '24:00:00']) {
    assert.equal(localToUtc({ date: '2026-03-09', time }, GYE).toISOString(), '2026-03-10T05:00:00.000Z', time)
  }
  assert.equal(localToUtc({ date: '2026-02-28', time: '24:00' }, GYE).toISOString(), '2026-03-01T05:00:00.000Z')
  // Fractions are dropped: the conversion works in whole seconds.
  assert.equal(localToUtc({ date: '2026-03-09', time: '09:00:00.5' }, GYE).toISOString(), '2026-03-09T14:00:00.000Z')
})

test('the weekday is the local one, not the UTC one', () => {
  // 02:00Z on Tuesday is still Monday 21:00 in Guayaquil (0 = Sunday ... 6 = Saturday).
  assert.deepEqual(utcToLocal(new Date('2026-03-10T02:00:00Z'), GYE), { date: '2026-03-09', time: '21:00:00', weekday: 1 })
})

test('only IANA zone names are valid', () => {
  for (const zone of [GYE, NY, 'UTC', 'Europe/Madrid']) assert.equal(isValidTimeZone(zone), true, zone)
  for (const zone of ['', 'Mars/Olympus', '+05:00', '-0500', 'not a zone', undefined, 42]) {
    assert.equal(isValidTimeZone(zone), false, String(zone))
  }
})

test('conversions reject an invalid zone, a malformed date or time, and an invalid instant', () => {
  assert.throws(() => localToUtc({ date: '2026-03-08', time: '09:00' }, 'Mars/Olympus'), RangeError)
  assert.throws(() => utcToLocal(new Date('2026-03-08T00:00:00Z'), '+05:00'), RangeError)
  for (const local of [
    { date: '2026-02-30', time: '09:00' },
    { date: '2026-3-8', time: '09:00' },
    { date: '2026-02-30', time: '24:00' },
    { date: '2026-03-08', time: '24:01' },
    { date: '2026-03-08', time: '24:00:01' },
    { date: '2026-03-08', time: '09:00:00.' },
    { date: '2026-03-08', time: '9:00' },
    { date: '2026-03-08', time: '09:60' },
  ]) {
    assert.throws(() => localToUtc(local, GYE), RangeError, JSON.stringify(local))
  }
  assert.throws(() => utcToLocal(new Date('nope'), GYE), RangeError)
})
