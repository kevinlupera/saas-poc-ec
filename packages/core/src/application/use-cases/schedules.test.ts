import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlanLimitReachedError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import { InvalidScheduleError, OutsideOpeningHoursError, ProfessionalNotFoundError, ProfessionalsOutsideError, type Schedule } from '../../domain/schedule.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { ScheduleStore } from '../ports/out/schedule-store.ts'
import { makeScheduleUseCases } from './schedules.ts'

const ID = '0b6f6c1e-2a7d-4c55-8f0e-3d4e5f6a7b8c'
const as = (role: Principal['role'], id = 'u1'): Principal => ({ kind: 'user', id, tenantId: 't1', role })
const key = (...scopes: NonNullable<Principal['scopes']>): Principal => ({ kind: 'apiKey', id: 'k1', tenantId: 't1', scopes })
const blocks = [{ weekday: 1, start: '09:00', end: '13:00' }]
const ana = { id: ID, name: 'Ana', userId: 'u1', blocks }
const luis = { id: 'p2', name: 'Luis', userId: 'u2', blocks: [] }
const stored: Schedule = { timeZone: 'America/Guayaquil', blocks, professionals: [ana, luis] }

function setup(over: Partial<ScheduleStore> = {}) {
  const calls: unknown[] = []
  const store: ScheduleStore = {
    get: async (...args) => (calls.push(['get', ...args]), stored),
    setOpening: async (...args) => (calls.push(['opening', ...args]), stored),
    setProfessional: async (...args) => (calls.push(['professional', ...args]), stored),
    ...over,
  }
  return { uc: makeScheduleUseCases(store), calls }
}

test('get: everyone with agenda:all or business:settings, only oneself with agenda:own', async () => {
  const { uc } = setup()
  for (const p of [as('owner'), as('recepcion'), key('agenda:all'), key('business:settings'), key('agenda:own', 'business:settings')]) assert.deepEqual(await uc.get(p, 't1'), stored)
  assert.deepEqual(await uc.get(as('profesional'), 't1'), { ...stored, professionals: [ana] })
  assert.deepEqual((await uc.get(key('agenda:own'), 't1')).professionals, [])
  for (const [p, tenant] of [[as('owner'), 't2'], [as('profesional'), 't2'], [key('business:revenue'), 't1']] as const) await assert.rejects(uc.get(p, tenant), ForbiddenError)
})

test('writes: only with business:settings in that business, checked before the input, which is normalized', async () => {
  const { uc, calls } = setup()
  for (const [p, tenant] of [[as('recepcion'), 't1'], [as('profesional'), 't1'], [key('agenda:all'), 't1'], [as('owner'), 't2']] as const) {
    await assert.rejects(uc.setOpening(p, tenant, {}), ForbiddenError)
    await assert.rejects(uc.setProfessional(p, tenant, 'nope', {}), ForbiddenError)
  }
  await assert.rejects(uc.setOpening(as('admin'), 't1', {}), InvalidScheduleError)
  await assert.rejects(uc.setProfessional(as('admin'), 't1', ID, { blocks: [{}] }), InvalidScheduleError)
  await assert.rejects(uc.setProfessional(as('admin'), 't1', 'not-a-uuid', { blocks }), ProfessionalNotFoundError)
  assert.deepEqual(calls, [])
  const touching = [{ weekday: 1, start: '11:00', end: '13:00' }, { weekday: 1, start: '09:00', end: '11:00' }]
  assert.deepEqual(await uc.setOpening(as('admin'), 't1', { blocks: touching }), stored)
  await uc.setProfessional(key('business:settings'), 't1', ID, { blocks: touching })
  assert.deepEqual(calls, [['opening', 't1', blocks], ['professional', 't1', ID, blocks]])
})

test('each refusal of the store is its error, with what does not fit', async () => {
  const opening = (answer: Awaited<ReturnType<ScheduleStore['setOpening']>>) => setup({ setOpening: async () => answer }).uc.setOpening(as('owner'), 't1', { blocks })
  const professional = (answer: Awaited<ReturnType<ScheduleStore['setProfessional']>>) => setup({ setProfessional: async () => answer }).uc.setProfessional(as('owner'), 't1', ID, { blocks })
  const outside = [{ id: ID, name: 'Ana', weekdays: [1, 6] }]
  await assert.rejects(opening({ outside }), (e) => e instanceof ProfessionalsOutsideError && e.professionals === outside)
  await assert.rejects(opening({ planLimit: 'maxLocations' }), PlanLimitReachedError)
  await assert.rejects(opening('suspended'), TenantSuspendedError)
  await assert.rejects(professional({ outsideWeekdays: [6] }), (e) => e instanceof OutsideOpeningHoursError && e.weekdays[0] === 6)
  await assert.rejects(professional('not_found'), ProfessionalNotFoundError)
  await assert.rejects(professional('suspended'), TenantSuspendedError)
})
