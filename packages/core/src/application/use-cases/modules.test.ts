import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidModuleError, ModuleDisabledError, ModuleKeyTakenError, ModuleNotFoundError, type Module } from '../../domain/module.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { ForbiddenError, TwoFactorRequiredError } from '../errors.ts'
import type { ModuleCatalog, TenantModuleInputs } from '../ports/out/module-catalog.ts'
import { makeModuleUseCases } from './modules.ts'

const staff = (role: string, twoFactorEnabled = true): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled }) })
const owner: Principal = { kind: 'user', id: 'owner', tenantId: 't1', role: 'owner' }
const general: Module = { key: 'api-access', name: 'API', description: '', stage: 'general' }
const beta: Module = { key: 'waitlist', name: 'Lista de espera', description: '', stage: 'beta' }

function setup(inputs: TenantModuleInputs | 'tenant_not_found' = { modules: [general, beta], overrides: new Map(), planModules: [] }, over: Partial<ModuleCatalog> = {}) {
  const calls: unknown[][] = []
  const record =
    <T>(name: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return value
    }
  const catalog: ModuleCatalog = {
    list: record('list', [general, beta]),
    create: record('create', general),
    update: record('update', general),
    forTenant: async () => inputs,
    setOverride: record('setOverride', 'ok' as const),
    ...over,
  }
  return { modules: makeModuleUseCases(catalog), calls }
}

test('every staff role reads the catalog; tenant members and staff without 2FA do not', async () => {
  const { modules } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.equal((await modules.list(staff(role))).length, 2)
  await assert.rejects(modules.list(owner), ForbiddenError)
  await assert.rejects(modules.list(staff('superadmin', false)), TwoFactorRequiredError)
})

test('only superadmin changes the catalog or a business, before anything reaches the catalog', async () => {
  const { modules, calls } = setup()
  for (const p of [staff('soporte'), staff('finanzas'), owner]) {
    await assert.rejects(modules.create(p, { key: 'x1', name: 'X', description: '', stage: 'beta' }), ForbiddenError)
    await assert.rejects(modules.update(p, 'x1', { name: 'X', description: '', stage: 'beta' }), ForbiddenError)
    await assert.rejects(modules.setForTenant(p, 't1', 'waitlist', { enabled: true, reason: 'r' }), ForbiddenError)
  }
  assert.deepEqual(calls, [])
})

test('create and update validate and record the actor; a taken key and an unknown module are distinct errors', async () => {
  const { modules, calls } = setup()
  await modules.create(staff('superadmin'), { key: 'waitlist', name: ' Lista ', description: ' d ', stage: 'beta' })
  assert.deepEqual(calls[0], ['create', { key: 'waitlist', name: 'Lista', description: 'd', stage: 'beta', actorId: 'id-superadmin' }])
  await assert.rejects(modules.create(staff('superadmin'), { key: 'Bad Key', name: 'X', description: '', stage: 'beta' }), InvalidModuleError)
  await assert.rejects(setup(undefined, { create: async () => 'key_taken' }).modules.create(staff('superadmin'), { key: 'x1', name: 'X', description: '', stage: 'beta' }), ModuleKeyTakenError)
  await assert.rejects(setup(undefined, { update: async () => 'not_found' }).modules.update(staff('superadmin'), 'x1', { name: 'X', description: '', stage: 'beta' }), ModuleNotFoundError)
})

test('beta access for one business: the override is recorded and the module reads as on, by override', async () => {
  const inputs: TenantModuleInputs = { modules: [general, beta], overrides: new Map(), planModules: ['api-access'] }
  const { modules, calls } = setup(inputs, {
    setOverride: async (...args) => {
      calls.push(['setOverride', ...args])
      inputs.overrides.set('waitlist', { enabled: true, reason: 'piloto', actor: 'id-superadmin', at: new Date(0) })
      return 'ok'
    },
  })
  const after = await modules.setForTenant(staff('superadmin'), 't1', 'waitlist', { enabled: true, reason: ' piloto ' })
  assert.deepEqual(calls, [['setOverride', 't1', 'waitlist', { enabled: true, actorId: 'id-superadmin', reason: 'piloto' }]])
  assert.deepEqual(
    after.map((m) => [m.key, m.enabled, m.source]),
    [
      ['api-access', true, 'plan'],
      ['waitlist', true, 'override'],
    ],
  )
})

test('setForTenant: null follows the plan again; bad input, unknown module and unknown tenant are refused', async () => {
  const { modules, calls } = setup()
  await modules.setForTenant(staff('superadmin'), 't1', 'waitlist', { enabled: null, reason: 'fin del piloto' })
  assert.deepEqual(calls[0], ['setOverride', 't1', 'waitlist', { enabled: null, actorId: 'id-superadmin', reason: 'fin del piloto' }])
  await assert.rejects(modules.setForTenant(staff('superadmin'), 't1', 'waitlist', { enabled: 'yes', reason: 'r' }), InvalidModuleError)
  await assert.rejects(modules.setForTenant(staff('superadmin'), 't1', 'waitlist', { enabled: true, reason: ' ' }), InvalidModuleError)
  await assert.rejects(setup(undefined, { setOverride: async () => 'module_not_found' }).modules.setForTenant(staff('superadmin'), 't1', 'x1', { enabled: true, reason: 'r' }), ModuleNotFoundError)
  await assert.rejects(setup(undefined, { setOverride: async () => 'tenant_not_found' }).modules.setForTenant(staff('superadmin'), 't9', 'x1', { enabled: true, reason: 'r' }), TenantNotFoundError)
  await assert.rejects(setup('tenant_not_found').modules.forTenant(staff('soporte'), 't9'), TenantNotFoundError)
})

test('a business reads only its own enabled keys', async () => {
  const { modules } = setup({ modules: [general, beta], overrides: new Map(), planModules: null })
  assert.deepEqual(await modules.enabledKeys(owner, 't1'), ['api-access'])
  await assert.rejects(modules.enabledKeys(owner, 't2'), ForbiddenError)
})

test('requireEnabled: off when not in the plan, unknown, or the tenant is gone', async () => {
  await setup({ modules: [general], overrides: new Map(), planModules: ['api-access'] }).modules.requireEnabled('t1', 'api-access')
  const err = await setup({ modules: [general], overrides: new Map(), planModules: [] })
    .modules.requireEnabled('t1', 'api-access')
    .catch((e: unknown) => e)
  assert.ok(err instanceof ModuleDisabledError)
  assert.equal(err.code, 'module_disabled')
  assert.equal(err.module, 'api-access')
  await assert.rejects(setup().modules.requireEnabled('t1', 'nope'), ModuleDisabledError)
  await assert.rejects(setup('tenant_not_found').modules.requireEnabled('t1', 'api-access'), ModuleDisabledError)
})

test('update without a description keeps the stored one', async () => {
  const { modules, calls } = setup()
  await modules.update(staff('superadmin'), 'waitlist', { name: 'Lista', stage: 'disabled' })
  await modules.update(staff('superadmin'), 'waitlist', { name: 'Lista', description: '', stage: 'disabled' })
  assert.deepEqual(calls, [
    ['update', 'waitlist', { name: 'Lista', stage: 'disabled', actorId: 'id-superadmin' }],
    ['update', 'waitlist', { name: 'Lista', description: '', stage: 'disabled', actorId: 'id-superadmin' }],
  ])
})

test('update changes only the fields given: a description change never touches the stage (a module disabled meanwhile stays disabled)', async () => {
  const { modules, calls } = setup()
  await modules.update(staff('superadmin'), 'waitlist', { description: 'Avisa si se libera un turno' })
  assert.deepEqual(calls, [['update', 'waitlist', { description: 'Avisa si se libera un turno', actorId: 'id-superadmin' }]])
  await assert.rejects(modules.update(staff('superadmin'), 'waitlist', {}), /nothing to change/)
  await assert.rejects(modules.update(staff('superadmin'), 'waitlist', { stage: 'on' }), /stage must be/)
})
