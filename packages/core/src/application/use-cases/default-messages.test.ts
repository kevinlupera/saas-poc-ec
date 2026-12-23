import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidMessageError } from '../../domain/message.ts'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { ForbiddenError, TwoFactorRequiredError } from '../errors.ts'
import type { DefaultMessages, StoredDefaultMessage } from '../ports/out/default-messages.ts'
import { makeDefaultMessageUseCases } from './default-messages.ts'

const staff = (role: string, twoFactorEnabled = true): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled }) })
const owner: Principal = { kind: 'user', id: 'owner', tenantId: 't1', role: 'owner' }
const stored: StoredDefaultMessage = { kind: 'reminder', locale: 'es', subject: 'Recordatorio', body: 'Hola {cliente}', updatedAt: new Date(0), updatedBy: 'migration' }

function setup() {
  const calls: unknown[][] = []
  const store: DefaultMessages = {
    list: async () => [stored],
    update: async (m) => {
      calls.push(['update', m])
      return { ...stored, ...m, updatedBy: m.actorId }
    },
    history: async (kind, locale) => {
      calls.push(['history', kind, locale])
      return []
    },
  }
  return { messages: makeDefaultMessageUseCases(store), calls }
}

test('every staff role reads the defaults and their history; tenant members and staff without 2FA do not', async () => {
  const { messages } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.deepEqual(await messages.list(staff(role)), [stored])
  await assert.rejects(messages.list(owner), ForbiddenError)
  await assert.rejects(messages.list(staff('soporte', false)), TwoFactorRequiredError)
  assert.deepEqual(await messages.history(staff('soporte'), { kind: 'reminder', locale: 'en' }), [])
  await assert.rejects(messages.history(staff('soporte'), { kind: 'nope', locale: 'en' }), InvalidMessageError)
})

test('only superadmin changes one, checked first, with the actor recorded', async () => {
  const { messages, calls } = setup()
  for (const p of [staff('soporte'), staff('finanzas'), owner]) await assert.rejects(messages.update(p, { kind: 'reminder', locale: 'es', subject: 'x', body: 'x' }), ForbiddenError)
  assert.deepEqual(calls, [])
  await assert.rejects(messages.update(staff('superadmin'), { kind: 'reminder', locale: 'es', subject: 'x', body: 'Hola {nombre}' }), /unknown variable/)
  await messages.update(staff('superadmin'), { kind: 'reminder', locale: 'es', subject: ' Recordatorio ', body: 'Te esperamos a las {hora}' })
  assert.deepEqual(calls, [['update', { kind: 'reminder', locale: 'es', subject: 'Recordatorio', body: 'Te esperamos a las {hora}', actorId: 'id-superadmin' }]])
})
