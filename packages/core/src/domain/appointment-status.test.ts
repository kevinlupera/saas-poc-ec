import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APPOINTMENT_STATUSES, type AppointmentStatus, canTransition, isTerminal } from './appointment-status.ts'

// Every allowed move. Anything not listed here must be rejected.
const VALID: ReadonlyArray<readonly [AppointmentStatus, AppointmentStatus]> = [
  ['held', 'pending'],
  ['pending', 'confirmed'],
  ['confirmed', 'arrived'],
  ['arrived', 'in_progress'],
  ['in_progress', 'completed'],
  ...(['held', 'pending', 'confirmed', 'arrived', 'in_progress'] as const).map((from) => [from, 'cancelled'] as const),
  // A no-show counts against the client (NA-23, NA-31): only before they arrive, never for an expired hold.
  ['pending', 'no_show'],
  ['confirmed', 'no_show'],
]

test('the statuses follow the issue order: held -> pending -> confirmed -> arrived -> in_progress -> completed, plus cancelled and no_show', () => {
  assert.deepEqual(APPOINTMENT_STATUSES, ['held', 'pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show'])
})

test('transition table: exactly the listed moves are valid, every other pair is rejected', () => {
  const valid = new Set(VALID.map(([from, to]) => `${from}->${to}`))
  for (const from of APPOINTMENT_STATUSES) {
    for (const to of APPOINTMENT_STATUSES) {
      assert.equal(canTransition(from, to), valid.has(`${from}->${to}`), `${from} -> ${to}`)
    }
  }
})

test('forward moves go one step at a time (no skipping, no going back)', () => {
  assert.equal(canTransition('held', 'confirmed'), false)
  assert.equal(canTransition('pending', 'completed'), false)
  assert.equal(canTransition('confirmed', 'pending'), false)
  assert.equal(canTransition('pending', 'pending'), false)
})

test('cancelled is reachable from every earlier state', () => {
  for (const from of ['held', 'pending', 'confirmed', 'arrived', 'in_progress'] as const) {
    assert.equal(canTransition(from, 'cancelled'), true, `${from} -> cancelled`)
  }
})

test('no_show only before the client arrives, never for a hold', () => {
  for (const from of ['pending', 'confirmed'] as const) assert.equal(canTransition(from, 'no_show'), true, `${from} -> no_show`)
  for (const from of ['held', 'arrived', 'in_progress'] as const) assert.equal(canTransition(from, 'no_show'), false, `${from} -> no_show`)
})

test('completed, cancelled and no_show are terminal: nothing leaves them', () => {
  for (const from of APPOINTMENT_STATUSES) {
    const terminal = from === 'completed' || from === 'cancelled' || from === 'no_show'
    assert.equal(isTerminal(from), terminal, from)
    if (terminal) for (const to of APPOINTMENT_STATUSES) assert.equal(canTransition(from, to), false, `${from} -> ${to}`)
  }
})

test('unknown statuses are never valid', () => {
  assert.equal(canTransition('held', 'archived' as AppointmentStatus), false)
  assert.equal(canTransition('archived' as AppointmentStatus, 'cancelled'), false)
})
