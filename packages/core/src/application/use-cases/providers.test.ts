import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { InvalidProviderError, ProviderNotFoundError, ProviderNotTestableError, type Provider } from '../../domain/provider.ts'
import { ForbiddenError } from '../errors.ts'
import type { ProviderRegistry, ProviderWithSecrets } from '../ports/out/provider-registry.ts'
import { makeProviderUseCases } from './providers.ts'

const staff = (role: string): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled: true }) })
const stored: Provider = { id: 'p1', kind: 'resend', channel: 'email', name: 'Resend', settings: { from: 'a@b.test' }, secretHints: { apiKey: '…9012' }, priority: 1, enabled: true, updatedAt: new Date(0), updatedBy: 's' }
const withSecrets: ProviderWithSecrets = { id: 'p1', kind: 'resend', channel: 'email', name: 'Resend', settings: { from: 'a@b.test' }, secrets: { apiKey: 're_123456789012' }, credentialsVersion: 'v1' }
const input = { kind: 'resend', name: 'Resend', settings: { from: 'a@b.test' }, secrets: { apiKey: 're_123456789012' }, priority: 1, enabled: true }

function setup(over: Partial<ProviderRegistry> = {}) {
  const calls: unknown[][] = []
  const tests: unknown[][] = []
  const registry: ProviderRegistry = {
    list: async () => [stored],
    create: async (i) => (calls.push(['create', i]), stored),
    update: async (id, i) => (calls.push(['update', id, i]), stored),
    history: async () => [],
    withSecrets: async (id) => (id === 'p1' ? withSecrets : null),
    channelWithSecrets: async () => ({ enabled: [withSecrets], disabled: [] }),
    ...over,
  }
  const uc = makeProviderUseCases(registry, { test: async (p, to) => (tests.push([p.id, to]), { ok: true }) })
  return { uc, calls, tests }
}

test('every staff role lists providers; only superadmin changes or tests them', async () => {
  const { uc, calls, tests } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.deepEqual(await uc.list(staff(role)), [stored])
  for (const role of ['soporte', 'finanzas']) {
    await assert.rejects(uc.create(staff(role), input), ForbiddenError)
    await assert.rejects(uc.update(staff(role), 'p1', input), ForbiddenError)
    await assert.rejects(uc.test(staff(role), 'p1', { to: 'x@y.test' }), ForbiddenError)
  }
  assert.deepEqual([calls, tests], [[], []])
})

test('create needs the secrets; an update may keep them, and a kind change then is refused', async () => {
  const { uc, calls } = setup()
  await uc.create(staff('superadmin'), input)
  await uc.update(staff('superadmin'), 'p1', { ...input, secrets: undefined, name: 'Resend 2' })
  assert.deepEqual((calls[0]![1] as { actorId: string; secrets: unknown }).secrets, { apiKey: 're_123456789012' })
  assert.equal((calls[1]![2] as { secrets: unknown }).secrets, undefined)
  await assert.rejects(uc.create(staff('superadmin'), { ...input, secrets: undefined }), InvalidProviderError)
  await assert.rejects(setup({ update: async () => 'secrets_required' }).uc.update(staff('superadmin'), 'p1', input), /secrets are required/)
  await assert.rejects(setup({ update: async () => 'not_found' }).uc.update(staff('superadmin'), 'p9', input), ProviderNotFoundError)
})

test('a test goes through that provider to the chosen recipient; storage has none', async () => {
  const { uc, tests } = setup()
  assert.deepEqual(await uc.test(staff('superadmin'), 'p1', { to: ' ana@b.test ' }), { ok: true })
  assert.deepEqual(tests, [['p1', 'ana@b.test']])
  await assert.rejects(uc.test(staff('superadmin'), 'p9', { to: 'a' }), ProviderNotFoundError)
  await assert.rejects(uc.test(staff('superadmin'), 'p1', { to: '' }), InvalidProviderError)
  await assert.rejects(uc.test(staff('superadmin'), 'p1', { to: '+593991234567' }), /email address/)
  const sms = setup({ withSecrets: async () => ({ ...withSecrets, kind: 'twilio', channel: 'sms' }) })
  await assert.rejects(sms.uc.test(staff('superadmin'), 'p1', { to: '0991234567' }), /international format/)
  assert.deepEqual(await sms.uc.test(staff('superadmin'), 'p1', { to: '+593991234567' }), { ok: true })
  const s3 = setup({ withSecrets: async () => ({ ...withSecrets, kind: 's3', channel: 'storage' }) })
  await assert.rejects(s3.uc.test(staff('superadmin'), 'p1', { to: 'x' }), ProviderNotTestableError)
})

test('a test through a provider whose credentials cannot be read says to enter them again', async () => {
  const { uc, tests } = setup({ withSecrets: async () => 'unreadable' as const })
  const result = await uc.test(staff('superadmin'), 'p1', { to: 'a@b.test' })
  assert.deepEqual(tests, [])
  assert.equal(result.ok, false)
  assert.match((result as { error: string }).error, /enter them again/)
})
