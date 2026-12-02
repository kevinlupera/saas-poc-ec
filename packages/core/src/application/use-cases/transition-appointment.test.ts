import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type AppointmentStatus, InvalidTransitionError } from '../../domain/appointment-status.ts'
import type { AppointmentEventPublisher, AppointmentStatusChanged } from '../ports/out/appointment-event-publisher.ts'
import type { AppointmentRepository, AppointmentStatusChange } from '../ports/out/appointment-repository.ts'
import {
  AppointmentNotFoundError,
  makeTransitionAppointment,
  TransitionConflictError,
} from './transition-appointment.ts'

const NOW = new Date('2026-11-28T15:00:00.000Z')

/** In-memory doubles that record calls in order, so tests can assert persist-before-publish. */
function setup(initial: Record<string, AppointmentStatus> = { a1: 'pending' }, opts: { conflict?: boolean } = {}) {
  const statuses = new Map(Object.entries(initial))
  const calls: string[] = []
  const history: AppointmentStatusChange[] = []
  const published: AppointmentStatusChanged[] = []
  const appointments: AppointmentRepository = {
    findStatus: async (tenantId, id) => (tenantId === 't1' ? statuses.get(id) : undefined),
    applyTransition: async (change) => {
      calls.push('persist')
      if (opts.conflict || statuses.get(change.appointmentId) !== change.from) return false
      statuses.set(change.appointmentId, change.to)
      history.push(change)
      return true
    },
  }
  const events: AppointmentEventPublisher = {
    publish: async (event) => {
      calls.push('publish')
      published.push(event)
    },
  }
  const transition = makeTransitionAppointment({ appointments, events, now: () => NOW })
  return { transition, statuses, calls, history, published }
}

const input = { tenantId: 't1', appointmentId: 'a1', to: 'confirmed' as AppointmentStatus, actorId: 'user-1', reason: 'Client confirmed by phone' }

test('a valid transition changes the status and records who, when and why', async () => {
  const s = setup()
  const change = await s.transition(input)
  const expected = { tenantId: 't1', appointmentId: 'a1', from: 'pending', to: 'confirmed', actorId: 'user-1', reason: 'Client confirmed by phone', changedAt: NOW }
  assert.deepEqual(change, expected)
  assert.equal(s.statuses.get('a1'), 'confirmed')
  assert.deepEqual(s.history, [expected])
})

test('a valid transition publishes one status-changed event after it is persisted', async () => {
  const s = setup()
  await s.transition(input)
  assert.deepEqual(s.calls, ['persist', 'publish'])
  assert.deepEqual(s.published, [
    { type: 'appointment.status_changed', tenantId: 't1', appointmentId: 'a1', from: 'pending', to: 'confirmed', actorId: 'user-1', reason: 'Client confirmed by phone', changedAt: NOW },
  ])
})

test('an invalid transition is rejected in the backend: nothing persisted, nothing published', async () => {
  const s = setup()
  await assert.rejects(s.transition({ ...input, to: 'completed' }), InvalidTransitionError)
  assert.equal(s.statuses.get('a1'), 'pending')
  assert.deepEqual(s.calls, [])
})

test('a terminal appointment cannot move', async () => {
  const s = setup({ a1: 'cancelled' })
  await assert.rejects(s.transition({ ...input, to: 'pending' }), InvalidTransitionError)
  await assert.rejects(s.transition({ ...input, to: 'no_show' }), InvalidTransitionError)
  assert.deepEqual(s.calls, [])
})

test('an unknown target status is rejected', async () => {
  const s = setup()
  await assert.rejects(s.transition({ ...input, to: 'archived' as AppointmentStatus }), InvalidTransitionError)
  assert.deepEqual(s.calls, [])
})

test('the reason and the actor are mandatory', async () => {
  const s = setup()
  await assert.rejects(s.transition({ ...input, reason: '   ' }), InvalidTransitionError)
  await assert.rejects(s.transition({ ...input, actorId: '' }), InvalidTransitionError)
  assert.deepEqual(s.calls, [])
})

test('the reason is stored trimmed', async () => {
  const s = setup()
  const change = await s.transition({ ...input, reason: '  Client confirmed  ' })
  assert.equal(change.reason, 'Client confirmed')
})

test('an appointment of another tenant, or a missing one, is not found', async () => {
  const s = setup()
  await assert.rejects(s.transition({ ...input, tenantId: 't2' }), AppointmentNotFoundError)
  await assert.rejects(s.transition({ ...input, appointmentId: 'nope' }), AppointmentNotFoundError)
  assert.deepEqual(s.calls, [])
})

test('a concurrent change that won first makes this one fail: nothing published', async () => {
  const s = setup({ a1: 'pending' }, { conflict: true })
  await assert.rejects(s.transition(input), TransitionConflictError)
  assert.deepEqual(s.calls, ['persist'])
  assert.deepEqual(s.published, [])
})
