import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Principal } from '../../domain/principal.ts'
import { InvalidServiceError, ServiceNotFoundError, type Service } from '../../domain/service.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { ServiceCatalog } from '../ports/out/service-catalog.ts'
import { makeServiceUseCases } from './services.ts'

const ID = '0b6f6c1e-2a7d-4c55-8f0e-3d4e5f6a7b8c'
const as = (role: Principal['role']): Principal => ({ kind: 'user', id: 'u1', tenantId: 't1', role })
const key = (...scopes: NonNullable<Principal['scopes']>): Principal => ({ kind: 'apiKey', id: 'k1', tenantId: 't1', scopes })
const stored: Service = { id: ID, name: 'Corte', description: null, category: null, durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0, price: null, hidden: false, archivedAt: null }

function setup(over: Partial<ServiceCatalog> = {}) {
  const calls: unknown[] = []
  const store: ServiceCatalog = {
    list: async (...args) => (calls.push(['list', ...args]), [stored]),
    create: async (...args) => (calls.push(['create', ...args]), stored),
    update: async (...args) => (calls.push(['update', ...args]), stored),
    ...over,
  }
  return { uc: makeServiceUseCases(store), calls }
}

test('list: any member, any agenda scope and whoever writes the catalog; archived only when asked', async () => {
  const { uc, calls } = setup()
  for (const p of [as('owner'), as('recepcion'), as('profesional'), key('agenda:own'), key('agenda:all'), key('business:settings')]) assert.deepEqual(await uc.list(p, 't1'), [stored])
  await uc.list(as('owner'), 't1', { includeArchived: true })
  assert.deepEqual([calls[0], calls.at(-1)], [['list', 't1', false], ['list', 't1', true]])
  await assert.rejects(uc.list(as('owner'), 't2'), ForbiddenError)
  await assert.rejects(uc.list(key('business:revenue'), 't1'), ForbiddenError)
})

test('create and update: only with business:settings in that business, checked before the input', async () => {
  const { uc, calls } = setup()
  for (const [p, tenant] of [[as('recepcion'), 't1'], [as('profesional'), 't1'], [key('agenda:all'), 't1'], [as('owner'), 't2']] as const) {
    await assert.rejects(uc.create(p, tenant, {}), ForbiddenError)
    await assert.rejects(uc.update(p, tenant, 'nope', {}), ForbiddenError)
  }
  await assert.rejects(uc.create(as('admin'), 't1', { name: 'Corte', durationMin: 2 }), InvalidServiceError)
  await assert.rejects(uc.update(as('admin'), 't1', ID, { bufferAfterMin: -1 }), InvalidServiceError)
  assert.deepEqual(calls, [])
  await uc.create(as('admin'), 't1', { name: ' Corte ', durationMin: 30 })
  await uc.update(key('business:settings'), 't1', ID, { archived: true })
  assert.deepEqual(calls, [
    ['create', 't1', { name: 'Corte', description: null, category: null, durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0, price: null, hidden: false }],
    ['update', 't1', ID, { archived: true }],
  ])
})

test('an unknown or malformed id is not found; a suspended business is refused', async () => {
  const missing = setup({ update: async () => 'not_found' }).uc
  await assert.rejects(missing.update(as('owner'), 't1', ID, { hidden: true }), ServiceNotFoundError)
  const { uc, calls } = setup()
  await assert.rejects(uc.update(as('owner'), 't1', 'not-a-uuid', { hidden: true }), ServiceNotFoundError)
  assert.deepEqual(calls, [])
  const suspended = setup({ create: async () => 'suspended', update: async () => 'suspended' }).uc
  await assert.rejects(suspended.create(as('owner'), 't1', { name: 'Corte', durationMin: 30 }), TenantSuspendedError)
  await assert.rejects(suspended.update(as('owner'), 't1', ID, { hidden: true }), TenantSuspendedError)
})
