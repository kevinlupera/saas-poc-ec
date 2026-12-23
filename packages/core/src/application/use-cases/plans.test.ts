import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidPlanError, PlanCodeTakenError, PlanNotFoundError, TenantNotFoundError, type Plan, type PlanTerms } from '../../domain/plan.ts'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { ForbiddenError, TwoFactorRequiredError } from '../errors.ts'
import type { PlanCatalog } from '../ports/out/plan-catalog.ts'
import { makePlanUseCases } from './plans.ts'

const staff = (role: string, twoFactorEnabled = true): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled }) })
const owner: Principal = { kind: 'user', id: 'owner', tenantId: 't1', role: 'owner' }
const terms: PlanTerms = { priceCents: 0, currency: 'USD', maxProfessionals: 1, maxLocations: 1, maxBookingsPerMonth: 50, whatsappCredits: 0, smsCredits: 0, modules: [] }
const plan: Plan = { id: 'p1', code: 'free', name: 'Free', current: { id: 'v1', version: 1, createdAt: new Date(0), ...terms }, subscribers: { current: 0, outdated: 0 } }

function setup(over: Partial<PlanCatalog> = {}) {
  const calls: unknown[][] = []
  const record =
    <T>(name: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return value
    }
  const catalog: PlanCatalog = {
    list: record('list', [plan]),
    create: record('create', plan),
    publishVersion: record('publishVersion', plan),
    migrateSubscribers: record('migrateSubscribers', { migrated: 2, version: 3 }),
    assignPlan: record('assignPlan', 'ok' as const),
    ...over,
  }
  const modules = { list: async () => [{ key: 'api-access', name: 'API', description: '', stage: 'general' as const }] }
  return { plans: makePlanUseCases(catalog, modules), calls }
}

test('every staff role reads plans; tenant members and staff without 2FA do not', async () => {
  const { plans } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.deepEqual(await plans.list(staff(role)), [plan])
  await assert.rejects(plans.list(owner), ForbiddenError)
  await assert.rejects(plans.list(staff('superadmin', false)), TwoFactorRequiredError)
})

test('only superadmin changes plans or moves tenants, before anything reaches the catalog', async () => {
  const { plans, calls } = setup()
  for (const p of [staff('soporte'), staff('finanzas'), owner]) {
    await assert.rejects(plans.create(p, { code: 'pro', name: 'Pro', terms }), ForbiddenError)
    await assert.rejects(plans.publishVersion(p, 'p1', { name: 'Pro', terms }), ForbiddenError)
    await assert.rejects(plans.migrateSubscribers(p, 'p1', { reason: 'r' }), ForbiddenError)
    await assert.rejects(plans.assignPlan(p, 't1', { planId: 'p1', reason: 'r' }), ForbiddenError)
  }
  assert.deepEqual(calls, [])
})

test('create validates and records the actor; a taken code is a distinct error', async () => {
  const { plans, calls } = setup()
  await plans.create(staff('superadmin'), { code: ' pro ', name: 'Pro', terms: { ...terms, currency: 'usd' } })
  assert.deepEqual(calls[0], ['create', { code: 'pro', name: 'Pro', terms: { ...terms, currency: 'USD' }, actorId: 'id-superadmin' }])
  await assert.rejects(plans.create(staff('superadmin'), { code: 'P R O', name: 'Pro', terms }), InvalidPlanError)
  const taken = setup({ create: async () => 'code_taken' })
  await assert.rejects(taken.plans.create(staff('superadmin'), { code: 'pro', name: 'Pro', terms }), PlanCodeTakenError)
})

test('unknown plan or tenant are distinct errors; a reason is required to move tenants', async () => {
  const sa = staff('superadmin')
  await assert.rejects(setup({ publishVersion: async () => 'not_found' }).plans.publishVersion(sa, 'x', { name: 'Pro', terms }), PlanNotFoundError)
  await assert.rejects(setup({ migrateSubscribers: async () => 'not_found' }).plans.migrateSubscribers(sa, 'x', { reason: 'r' }), PlanNotFoundError)
  await assert.rejects(setup({ assignPlan: async () => 'plan_not_found' }).plans.assignPlan(sa, 't1', { planId: 'x', reason: 'r' }), PlanNotFoundError)
  await assert.rejects(setup({ assignPlan: async () => 'tenant_not_found' }).plans.assignPlan(sa, 'x', { planId: 'p1', reason: 'r' }), TenantNotFoundError)
  const { plans, calls } = setup()
  for (const reason of ['', '   ', 'x'.repeat(501)]) {
    await assert.rejects(plans.assignPlan(sa, 't1', { planId: 'p1', reason }), /reason/)
    await assert.rejects(plans.migrateSubscribers(sa, 'p1', { reason }), /reason/)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await plans.migrateSubscribers(sa, 'p1', { reason: ' price change ' }), { migrated: 2, version: 3 })
  assert.deepEqual(calls[0], ['migrateSubscribers', 'p1', { actorId: 'id-superadmin', reason: 'price change' }])
})

test('a plan can only list modules of the catalog: an unknown key would quietly give nothing', async () => {
  const { plans, calls } = setup()
  await plans.create(staff('superadmin'), { code: 'pro', name: 'Pro', terms: { ...terms, modules: ['api-access'] } })
  const err = await plans.publishVersion(staff('superadmin'), 'p1', { name: 'Pro', terms: { ...terms, modules: ['apiaccess', 'api-access'] } }).catch((e: unknown) => e)
  assert.ok(err instanceof InvalidPlanError)
  assert.match(err.message, /apiaccess/)
  await assert.rejects(plans.create(staff('superadmin'), { code: 'pro2', name: 'Pro', terms: { ...terms, modules: ['nope'] } }), InvalidPlanError)
  assert.equal(calls.length, 1)
})
