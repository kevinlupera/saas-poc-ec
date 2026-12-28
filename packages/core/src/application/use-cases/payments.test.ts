import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  InvalidPaymentError,
  PaymentAlreadyVoidedError,
  PaymentNotFoundError,
  PaymentReferenceTakenError,
  type NewPayment,
  type StoredPayment,
} from '../../domain/payment.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { ForbiddenError, TwoFactorRequiredError } from '../errors.ts'
import { makePaymentUseCases } from './payments.ts'

const NOW = new Date('2026-12-23T15:00:00Z')
const staff = (role: string, twoFactorEnabled = true): Principal => ({ kind: 'user', id: role, ...resolvePlatformAccess({ role, twoFactorEnabled }) })
const owner: Principal = { kind: 'user', id: 'o', tenantId: 't1', role: 'owner' }

const stored: StoredPayment = {
  id: 'p1',
  amountCents: 1900,
  currency: 'USD',
  method: 'transfer',
  paidOn: '2026-12-20',
  reference: 'TRX-00987654',
  payerName: 'Ana Pérez',
  note: 'Paid from her personal account',
  recordedAt: NOW,
  recordedBy: 'fin@example.test',
  voided: { at: NOW, by: 'fin@example.test', reason: 'Belongs to Ana Pérez, TRX-00987654' },
}
const valid = { amountCents: 1900, currency: 'usd', method: 'transfer', paidOn: '2026-12-20', reference: ' trx 0098-7654 ', payerName: ' Ana Pérez ', note: '' }

function setup(row: StoredPayment = stored) {
  const calls: unknown[] = []
  const payments = makePaymentUseCases(
    {
      list: async (tenantId) => {
        calls.push(['list', tenantId])
        return tenantId === 'gone' ? 'not_found' : [row]
      },
      record: async (tenantId, input: NewPayment) => {
        calls.push(['record', tenantId, input])
        return tenantId === 'gone' ? 'not_found' : tenantId === 'dup' ? 'reference_taken' : row
      },
      void: async (tenantId, paymentId, input) => {
        calls.push(['void', tenantId, paymentId, input])
        return paymentId === 'gone' ? 'not_found' : paymentId === 'twice' ? 'already_voided' : row
      },
    },
    () => NOW,
  )
  return { payments, calls }
}

test('soporte sees amount, date, method and the last 4 of the reference; nothing else about the payer', async () => {
  const { payments } = setup()
  const { visibility, items } = await payments.list(staff('soporte'), 't1')
  assert.equal(visibility, 'masked')
  assert.deepEqual(items, [
    {
      id: 'p1',
      amountCents: 1900,
      currency: 'USD',
      method: 'transfer',
      paidOn: '2026-12-20',
      referenceLast4: '7654',
      reference: null,
      payerName: null,
      note: null,
      recordedAt: NOW,
      recordedBy: 'fin@example.test',
      voided: { at: NOW, by: 'fin@example.test', reason: null },
    },
  ])
  // Free text can repeat the payer or the reference: no copy may survive anywhere in the answer.
  assert.doesNotMatch(JSON.stringify(items), /Ana|00987654|personal/)
})

test('a short reference gives soporte no hint: its last 4 would be most of it', async () => {
  for (const [reference, hint] of [['1234', null], ['1234567', null], ['12345678', '5678'], [null, null]] as const) {
    const { items } = await setup({ ...stored, reference }).payments.list(staff('soporte'), 't1')
    assert.equal(items[0]!.referenceLast4, hint)
    assert.equal(items[0]!.reference, null)
  }
})

test('finanzas and superadmin see the full payment', async () => {
  const { payments } = setup()
  for (const role of ['finanzas', 'superadmin']) {
    const { visibility, items } = await payments.list(staff(role), 't1')
    assert.equal(visibility, 'full')
    assert.deepEqual(items, [{ ...stored, referenceLast4: '7654' }])
  }
})

test('everyone else is refused before any read or write', async () => {
  const { payments, calls } = setup()
  for (const p of [owner, { kind: 'apiKey', id: 'k', tenantId: 't1', scopes: ['agenda:all'] } satisfies Principal]) {
    await assert.rejects(payments.list(p, 't1'), ForbiddenError)
    await assert.rejects(payments.record(p, 't1', valid), ForbiddenError)
    await assert.rejects(payments.void(p, 't1', 'p1', { reason: 'r' }), ForbiddenError)
  }
  await assert.rejects(payments.list(staff('finanzas', false), 't1'), TwoFactorRequiredError)
  await assert.rejects(payments.record(staff('soporte'), 't1', valid), ForbiddenError)
  await assert.rejects(payments.void(staff('soporte'), 't1', 'p1', { reason: 'r' }), ForbiddenError)
  assert.deepEqual(calls, [])
})

test('record: finanzas and superadmin, normalized, with who recorded it', async () => {
  const { payments, calls } = setup()
  for (const role of ['finanzas', 'superadmin']) await payments.record(staff(role), 't1', valid)
  const input = { amountCents: 1900, currency: 'USD', method: 'transfer', paidOn: '2026-12-20', reference: 'TRX00987654', payerName: 'Ana Pérez', note: null }
  assert.deepEqual(calls, [
    ['record', 't1', { ...input, actorId: 'finanzas' }],
    ['record', 't1', { ...input, actorId: 'superadmin' }],
  ])
})

test('record: a malformed payment is refused before it is written', async () => {
  const { payments, calls } = setup()
  const bad: Record<string, unknown>[] = [
    { amountCents: 0 },
    { amountCents: -1 },
    { amountCents: 1.5 },
    { amountCents: '1900' },
    { amountCents: 2_147_483_648 },
    { currency: 'dollars' },
    { method: 'crypto' },
    { paidOn: '2026-02-30' },
    { paidOn: '20/12/2026' },
    { paidOn: '2026-12-24' },
    { paidOn: '2019-12-31' },
    { reference: undefined },
    { reference: ' ' },
    { reference: ' - ' },
    { reference: 'x'.repeat(101) },
    { payerName: 'x'.repeat(201) },
    { note: 'x'.repeat(501) },
    { note: 3 },
  ]
  for (const over of bad) await assert.rejects(payments.record(staff('finanzas'), 't1', { ...valid, ...over }), InvalidPaymentError, JSON.stringify(over))
  assert.deepEqual(calls, [])
  // Cash has no bank reference.
  await payments.record(staff('finanzas'), 't1', { ...valid, method: 'cash', reference: undefined })
  assert.equal(calls.length, 1)
})

test('record and void: each refusal of the store is its own error', async () => {
  const { payments } = setup()
  const fin = staff('finanzas')
  await assert.rejects(payments.list(fin, 'gone'), TenantNotFoundError)
  await assert.rejects(payments.record(fin, 'gone', valid), TenantNotFoundError)
  await assert.rejects(payments.record(fin, 'dup', valid), PaymentReferenceTakenError)
  await assert.rejects(payments.void(fin, 't1', 'gone', { reason: 'r' }), PaymentNotFoundError)
  await assert.rejects(payments.void(fin, 't1', 'twice', { reason: 'r' }), PaymentAlreadyVoidedError)
  await assert.rejects(payments.void(fin, 't1', 'p1', { reason: ' ' }), InvalidPaymentError)
})

test('record: a card number is refused in every field, however it is typed', async () => {
  const { payments, calls } = setup()
  for (const pan of ['4111111111111111', '4111 1111 1111 1111', '4111-1111-1111-1111', '378282246310005', '6011000990139424'])
    for (const field of ['reference', 'payerName', 'note'])
      await assert.rejects(payments.record(staff('finanzas'), 't1', { ...valid, [field]: `Pago ${pan} ok` }), /looks like a card number/, `${field}: ${pan}`)
  // Other separators, and another number next to the card, do not hide it.
  for (const text of ['4111  1111  1111  1111', '4111.1111.1111.1111', '4111\t1111\t1111\t1111', '4111 - 1111 - 1111 - 1111', '4111/1111/1111/1111', '4111–1111–1111–1111', 'Cuota 12 4111 1111 1111 1111', '2026-12-20 4111111111111111', '4111 1111 1111 1111 12/28 123'])
    for (const field of ['reference', 'payerName', 'note'])
      await assert.rejects(payments.record(staff('finanzas'), 't1', { ...valid, [field]: text }), /looks like a card number/, `${field}: ${text}`)
  assert.deepEqual(calls, [])
  // Bank references, authorization codes and the last 4 digits are fine, and so is a long number that fails Luhn.
  for (const reference of ['TRX-00987654', 'AUTH 123456', '**** 1111', '4111111111111112', '12345678901234567890', '2026-12-20 00987654']) {
    await payments.record(staff('finanzas'), 't1', { ...valid, reference })
  }
  assert.equal(calls.length, 6)
})
