import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidPlanError, PLAN_MAX_INT, validatePlanIdentity, validatePlanTerms, type PlanTerms } from './plan.ts'

const terms = (over: Partial<PlanTerms> = {}): PlanTerms => ({
  priceCents: 1900,
  currency: 'usd',
  maxProfessionals: 3,
  maxLocations: 1,
  maxBookingsPerMonth: null,
  whatsappCredits: 100,
  smsCredits: 0,
  modules: ['reminders', 'agenda', 'reminders'],
  ...over,
})

test('terms are normalized: currency upper case, modules sorted and unique, null means unlimited', () => {
  assert.deepEqual(validatePlanTerms(terms()), {
    priceCents: 1900,
    currency: 'USD',
    maxProfessionals: 3,
    maxLocations: 1,
    maxBookingsPerMonth: null,
    whatsappCredits: 100,
    smsCredits: 0,
    modules: ['agenda', 'reminders'],
  })
})

test('a zero limit is a limit, not unlimited', () => {
  assert.equal(validatePlanTerms(terms({ maxLocations: 0 })).maxLocations, 0)
})

test('counts and prices must be whole numbers within a Postgres integer', () => {
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, PLAN_MAX_INT + 1, '3' as unknown as number]) {
    assert.throws(() => validatePlanTerms(terms({ maxProfessionals: bad })), InvalidPlanError)
    assert.throws(() => validatePlanTerms(terms({ priceCents: bad })), InvalidPlanError)
  }
  // Price and credits have no "unlimited".
  assert.throws(() => validatePlanTerms(terms({ priceCents: null as unknown as number })), /priceCents/)
  assert.throws(() => validatePlanTerms(terms({ smsCredits: null as unknown as number })), /smsCredits/)
})

test('currency and module keys are checked', () => {
  for (const currency of ['US', 'usdx', '', '$$$']) assert.throws(() => validatePlanTerms(terms({ currency })), /currency/)
  for (const modules of [['Agenda'], ['a'], ['-x'], ['with space'], [1 as unknown as string]]) {
    assert.throws(() => validatePlanTerms(terms({ modules })), /modules/)
  }
})

test('plan code and name', () => {
  assert.deepEqual(validatePlanIdentity({ code: ' pro-2026 ', name: ' Pro ' }), { code: 'pro-2026', name: 'Pro' })
  for (const code of ['P', 'Pro', 'pro plan', '-pro', 'x'.repeat(41)]) assert.throws(() => validatePlanIdentity({ code, name: 'Pro' }), /code/)
  for (const name of ['', '   ', 'x'.repeat(101)]) assert.throws(() => validatePlanIdentity({ code: 'pro', name }), /name/)
})
