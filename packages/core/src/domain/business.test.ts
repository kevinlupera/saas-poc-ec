import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidBusinessError, validateNewBusiness } from './business.ts'

const valid = { name: ' Barbería Ana ', slug: 'Barberia-Ana', ownerEmail: ' Ana@Example.TEST ', ownerName: 'Ana', templateKey: 'barberia', planId: 'p1', reason: 'Vendido en feria' }

test('a new business is trimmed and its slug and owner email lowercased; trial is off unless asked', () => {
  assert.deepEqual(validateNewBusiness(valid), { ...valid, name: 'Barbería Ana', slug: 'barberia-ana', ownerEmail: 'ana@example.test', trial: false })
  assert.equal(validateNewBusiness({ ...valid, trial: true }).trial, true)
})

test('slug, email, fields and trial are checked', () => {
  for (const slug of ['ab', '-abc', 'abc-', 'a b c', 'ñandú', 'x'.repeat(51)]) assert.throws(() => validateNewBusiness({ ...valid, slug }), /slug/, slug)
  for (const ownerEmail of ['ana', 'ana@x', '@x.com', 'a b@x.com']) assert.throws(() => validateNewBusiness({ ...valid, ownerEmail }), /ownerEmail/, ownerEmail)
  assert.throws(() => validateNewBusiness({ ...valid, name: ' ' }), /name/)
  assert.throws(() => validateNewBusiness({ ...valid, reason: 'x'.repeat(451) }), /reason/)
  assert.throws(() => validateNewBusiness({ ...valid, trial: 'yes' }), InvalidBusinessError)
})
