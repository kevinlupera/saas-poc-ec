import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AlreadyOwnerError, BusinessSlugTakenError, InvalidBusinessError, TemplateLockedError } from '../../domain/business.ts'
import type { Principal } from '../../domain/principal.ts'
import { barberia } from '../../domain/template.fixture.ts'
import { TemplateNotFoundError } from '../../domain/template.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { BusinessOnboarding, BusinessProfile } from '../ports/out/business-onboarding.ts'
import { makeOnboardingUseCases } from './onboarding.ts'

const person: Principal = { kind: 'user', id: 'u1' }
const as = (role: Principal['role']): Principal => ({ kind: 'user', id: 'u1', tenantId: 't1', role })
const input = { name: ' Barbería Ana ', slug: 'Barberia-Ana', templateKey: 'barberia' }
const profile: BusinessProfile = { tenantId: 't1', name: 'Barbería Ana', slug: 'barberia-ana', templateKey: 'barberia', terminology: barberia.terminology, fields: [], policies: barberia.policies, services: [], canChangeTemplate: true }

function setup(over: Partial<BusinessOnboarding> = {}) {
  const calls: unknown[] = []
  const store: BusinessOnboarding = {
    types: async () => [],
    register: async (i) => {
      calls.push(i)
      return { tenantId: 't1' }
    },
    profile: async () => profile,
    changeTemplate: async (tenantId, key) => {
      calls.push([tenantId, key])
      return 'ok'
    },
    ...over,
  }
  return { uc: makeOnboardingUseCases(store), calls }
}

test('register: the caller becomes the owner, whatever the body says; fields are normalized', async () => {
  const { uc, calls } = setup()
  assert.deepEqual(await uc.register(person, { ...input, userId: 'someone-else', planId: 'pro' }), { tenantId: 't1' })
  await uc.register({ kind: 'agent', id: 'u2' }, input)
  await uc.register({ ...person, sessionId: 's1' }, { ...input, sessionId: 'someone-elses' })
  const stored = { name: 'Barbería Ana', slug: 'barberia-ana', templateKey: 'barberia' }
  assert.deepEqual(calls, [{ ...stored, userId: 'u1' }, { ...stored, userId: 'u2' }, { ...stored, userId: 'u1', sessionId: 's1' }])
})

test('register: an API key cannot, and a bad field is named before anything is stored', async () => {
  const { uc, calls } = setup()
  const key: Principal = { kind: 'apiKey', id: 'k', tenantId: 't1', scopes: ['business:settings'] }
  await assert.rejects(uc.register(key, input), ForbiddenError)
  await assert.rejects(uc.types(key), ForbiddenError)
  for (const field of ['name', 'slug', 'templateKey']) {
    await assert.rejects(uc.register(person, { ...input, [field]: ' ' }), (e) => e instanceof InvalidBusinessError && e.message.startsWith(field))
  }
  assert.deepEqual(calls, [])
})

test('register: each refusal has its error', async () => {
  for (const [result, error] of [['already_owner', AlreadyOwnerError], ['slug_taken', BusinessSlugTakenError], ['template_not_found', TemplateNotFoundError]] as const) {
    await assert.rejects(setup({ register: async () => result }).uc.register(person, input), error)
  }
})

test('profile: any member of the business, nobody else', async () => {
  const { uc } = setup()
  assert.deepEqual(await uc.profile(as('profesional'), 't1'), profile)
  await assert.rejects(uc.profile(as('owner'), 't2'), ForbiddenError)
  await assert.rejects(uc.profile(person, 't1'), ForbiddenError)
})

test('change template: owner and admin only; each refusal has its error', async () => {
  const { uc, calls } = setup()
  assert.deepEqual(await uc.changeTemplate(as('admin'), 't1', { templateKey: 'consultorio' }), profile)
  for (const p of [as('recepcion'), as('profesional'), person]) await assert.rejects(uc.changeTemplate(p, 't1', { templateKey: 'consultorio' }), ForbiddenError)
  await assert.rejects(uc.changeTemplate(as('owner'), 't2', { templateKey: 'consultorio' }), ForbiddenError)
  await assert.rejects(uc.changeTemplate(as('owner'), 't1', { templateKey: 3 }), InvalidBusinessError)
  assert.deepEqual(calls, [['t1', 'consultorio']])
  for (const [result, error] of [['has_appointments', TemplateLockedError], ['template_not_found', TemplateNotFoundError], ['suspended', TenantSuspendedError]] as const) {
    await assert.rejects(setup({ changeTemplate: async () => result }).uc.changeTemplate(as('owner'), 't1', { templateKey: 'x' }), error)
  }
})
