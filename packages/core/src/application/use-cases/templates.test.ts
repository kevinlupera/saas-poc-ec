import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { barberia } from '../../domain/template.fixture.ts'
import { InvalidTemplateError, TemplateKeyTakenError, TemplateNotFoundError, TemplateVersionConflictError, type Template } from '../../domain/template.ts'
import { ForbiddenError, TwoFactorRequiredError } from '../errors.ts'
import type { TemplateCatalog } from '../ports/out/template-catalog.ts'
import { makeTemplateUseCases } from './templates.ts'

const staff = (role: string, twoFactorEnabled = true): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled }) })
const owner: Principal = { kind: 'user', id: 'owner', tenantId: 't1', role: 'owner' }
const template: Template = { id: 'tp1', key: 'barberia', name: 'Barbería', current: { id: 'v1', version: 1, content: barberia, createdAt: new Date(0) }, businesses: { current: 0, outdated: 0 } }
const modules = { list: async () => [{ key: 'waitlist', name: 'Lista', description: '', stage: 'beta' as const }] }

function setup(over: Partial<TemplateCatalog> = {}) {
  const calls: unknown[][] = []
  const record =
    <T>(name: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return value
    }
  const catalog: TemplateCatalog = {
    list: record('list', [template]),
    get: record('get', { ...template, versions: [] }),
    create: record('create', template),
    publishVersion: record('publishVersion', template),
    ...over,
  }
  return { templates: makeTemplateUseCases(catalog, modules), calls }
}

test('every staff role reads templates; tenant members and staff without 2FA do not', async () => {
  const { templates } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.deepEqual(await templates.list(staff(role)), [template])
  await assert.rejects(templates.list(owner), ForbiddenError)
  await assert.rejects(templates.get(staff('superadmin', false), 'tp1'), TwoFactorRequiredError)
  await assert.rejects(setup({ get: async () => 'not_found' }).templates.get(staff('soporte'), 'nope'), TemplateNotFoundError)
})

test('only superadmin creates or publishes, before anything reaches the catalog', async () => {
  const { templates, calls } = setup()
  for (const p of [staff('soporte'), staff('finanzas'), owner]) {
    await assert.rejects(templates.create(p, { key: 'spa', name: 'Spa', content: barberia }), ForbiddenError)
    await assert.rejects(templates.publishVersion(p, 'tp1', { name: 'Spa', content: barberia, baseVersionId: 'v1' }), ForbiddenError)
  }
  assert.deepEqual(calls, [])
})

test('create validates and records the actor; a taken key is a distinct error', async () => {
  const { templates, calls } = setup()
  await templates.create(staff('superadmin'), { key: 'barberia', name: ' Barbería ', content: barberia })
  assert.deepEqual(calls[0], ['create', { key: 'barberia', name: 'Barbería', content: barberia, actorId: 'id-superadmin' }])
  await assert.rejects(templates.create(staff('superadmin'), { key: 'barberia', name: 'B', content: { ...barberia, services: 'x' } }), InvalidTemplateError)
  await assert.rejects(setup({ create: async () => 'key_taken' }).templates.create(staff('superadmin'), { key: 'barberia', name: 'B', content: barberia }), TemplateKeyTakenError)
})

test('modules must be in the catalog; publishing an unknown template is reported', async () => {
  const { templates, calls } = setup()
  await templates.publishVersion(staff('superadmin'), 'tp1', { name: 'Barbería', content: { ...barberia, modules: ['waitlist'] }, baseVersionId: 'v1' })
  const err = await templates.publishVersion(staff('superadmin'), 'tp1', { name: 'Barbería', content: { ...barberia, modules: ['fichas'] }, baseVersionId: 'v1' }).catch((e: unknown) => e)
  assert.ok(err instanceof InvalidTemplateError)
  assert.match(err.message, /fichas/)
  assert.equal(calls.length, 1)
  await assert.rejects(setup({ publishVersion: async () => 'not_found' }).templates.publishVersion(staff('superadmin'), 'nope', { name: 'B', content: barberia, baseVersionId: 'v1' }), TemplateNotFoundError)
})

test('publishing needs the version it starts from; a version published meanwhile is refused, not overwritten', async () => {
  const { templates } = setup({ publishVersion: async () => 'stale' })
  await assert.rejects(templates.publishVersion(staff('superadmin'), 'tp1', { name: 'B', content: barberia, baseVersionId: 'v1' }), TemplateVersionConflictError)
  await assert.rejects(setup().templates.publishVersion(staff('superadmin'), 'tp1', { name: 'B', content: barberia, baseVersionId: undefined }), /baseVersionId is required/)
})
