import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidModuleError, resolveModule, validateModuleFields, validateModuleKey, type Module, type ModuleOverride } from './module.ts'

const mod = (stage: Module['stage']): Module => ({ key: 'waitlist', name: 'Lista de espera', description: '', stage })
const override = (enabled: boolean): ModuleOverride => ({ enabled, reason: 'r', actor: 's', at: new Date(0) })

test('a general module follows the plan; a business without a plan has it', () => {
  assert.deepEqual(resolveModule(mod('general'), null, ['waitlist']), { enabled: true, source: 'plan' })
  assert.deepEqual(resolveModule(mod('general'), null, ['other']), { enabled: false, source: 'not_in_plan' })
  assert.deepEqual(resolveModule(mod('general'), null, null), { enabled: true, source: 'no_plan' })
})

test('a beta module is on only for businesses given access, whatever their plan', () => {
  assert.deepEqual(resolveModule(mod('beta'), null, ['waitlist']), { enabled: false, source: 'beta' })
  assert.deepEqual(resolveModule(mod('beta'), null, null), { enabled: false, source: 'beta' })
  assert.deepEqual(resolveModule(mod('beta'), override(true), []), { enabled: true, source: 'override' })
})

test('an override wins over the plan, both ways', () => {
  assert.deepEqual(resolveModule(mod('general'), override(true), []), { enabled: true, source: 'override' })
  assert.deepEqual(resolveModule(mod('general'), override(false), ['waitlist']), { enabled: false, source: 'override' })
})

test('a disabled module is off for everyone, overrides included', () => {
  assert.deepEqual(resolveModule(mod('disabled'), override(true), ['waitlist']), { enabled: false, source: 'disabled' })
  assert.deepEqual(resolveModule(mod('disabled'), null, null), { enabled: false, source: 'disabled' })
})

test('validation: key shape, stage, name and description lengths', () => {
  assert.equal(validateModuleKey('wait-list'), 'wait-list')
  for (const bad of ['W', 'a', 'has space', '-x', 7]) assert.throws(() => validateModuleKey(bad), InvalidModuleError)
  assert.deepEqual(validateModuleFields({ name: ' Fichas ', description: undefined, stage: 'beta' }), { name: 'Fichas', description: '', stage: 'beta' })
  assert.throws(() => validateModuleFields({ name: '', description: '', stage: 'beta' }), InvalidModuleError)
  assert.throws(() => validateModuleFields({ name: 'x', description: 'd'.repeat(501), stage: 'beta' }), InvalidModuleError)
  assert.throws(() => validateModuleFields({ name: 'x', description: '', stage: 'on' }), InvalidModuleError)
})
