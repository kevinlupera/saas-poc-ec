import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clientServices, InvalidServiceError, validateService, validateServiceChange, type Service } from './service.ts'

const base = { name: 'Corte', durationMin: 30 }
const refused = (field: string) => (e: unknown) => e instanceof InvalidServiceError && e.message.startsWith(field)

test('a new service: text trimmed, blanks dropped, buffers zero, visible and without a price unless given', () => {
  assert.deepEqual(validateService({ ...base, name: '  Corte  ', category: '   ' }), {
    name: 'Corte', description: null, category: null, durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0, price: null, hidden: false,
  })
  assert.deepEqual(validateService({ ...base, description: ' Con tijera ', category: 'Pelo', bufferBeforeMin: 5, bufferAfterMin: 10, hidden: true, price: { kind: 'fixed', amountCents: 800 }, tenantId: 'x' }), {
    name: 'Corte', description: 'Con tijera', category: 'Pelo', durationMin: 30, bufferBeforeMin: 5, bufferAfterMin: 10, price: { kind: 'fixed', amountCents: 800 }, hidden: true,
  })
})

test('a bad field is refused by name', () => {
  for (const [over, field] of [
    [{ name: '  ' }, 'name'],
    [{ name: 'x'.repeat(101) }, 'name'],
    [{ description: 'x'.repeat(1001) }, 'description'],
    [{ category: 'x'.repeat(51) }, 'category'],
    [{ durationMin: 2 }, 'durationMin'],
    [{ durationMin: 1441 }, 'durationMin'],
    [{ durationMin: 30.5 }, 'durationMin'],
    [{ durationMin: undefined }, 'durationMin'],
    [{ bufferBeforeMin: -5 }, 'bufferBeforeMin'],
    [{ bufferAfterMin: 241 }, 'bufferAfterMin'],
    [{ hidden: 'yes' }, 'hidden'],
  ] as const) {
    assert.throws(() => validateService({ ...base, ...over }), refused(field), JSON.stringify(over).slice(0, 60))
  }
  validateService({ name: 'x'.repeat(100), description: 'x'.repeat(1000), category: 'x'.repeat(50), durationMin: 1440, bufferBeforeMin: 240, bufferAfterMin: 240 })
  validateService({ ...base, durationMin: 5 })
})

test('price kinds: fixed and from need an amount, free and not set take none', () => {
  const price = (p: unknown) => validateService({ ...base, price: p }).price
  assert.deepEqual(price({ kind: 'from', amountCents: 1500 }), { kind: 'from', amountCents: 1500 })
  assert.deepEqual(price({ kind: 'fixed', amountCents: 2_147_483_647 }), { kind: 'fixed', amountCents: 2_147_483_647 })
  assert.deepEqual(price({ kind: 'free' }), { kind: 'free', amountCents: null })
  assert.equal(price(null), null)
  for (const bad of [{ kind: 'free', amountCents: 500 }, { kind: 'fixed' }, { kind: 'from', amountCents: null }, { kind: 'fixed', amountCents: -1 }, { kind: 'fixed', amountCents: 1.5 }, { kind: 'fixed', amountCents: 2_147_483_648 }, { amountCents: 500 }, { kind: 'hourly', amountCents: 1 }, 800]) {
    assert.throws(() => price(bad), refused('price'), JSON.stringify(bad))
  }
})

test('a change holds only the fields given, checked as on creation', () => {
  assert.deepEqual(validateServiceChange({ durationMin: 45 }), { durationMin: 45 })
  assert.deepEqual(validateServiceChange({ description: null, price: null, archived: true }), { description: null, price: null, archived: true })
  assert.throws(() => validateServiceChange({ name: ' ' }), refused('name'))
  assert.throws(() => validateServiceChange({ archived: 'no' }), refused('archived'))
  assert.throws(() => validateServiceChange({ name: undefined, other: 1 }), InvalidServiceError)
})

test('clients see active, visible services, never their buffers', () => {
  const service: Service = { id: 's1', name: 'Corte', description: 'd', category: 'c', durationMin: 30, bufferBeforeMin: 5, bufferAfterMin: 10, price: { kind: 'from', amountCents: 800 }, hidden: false, archivedAt: null }
  assert.deepEqual(clientServices([service, { ...service, id: 's2', hidden: true }, { ...service, id: 's3', archivedAt: new Date() }]), [
    { id: 's1', name: 'Corte', description: 'd', category: 'c', durationMin: 30, price: { kind: 'from', amountCents: 800 } },
  ])
})
