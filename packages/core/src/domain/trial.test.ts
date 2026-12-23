import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidTrialPolicyError, trialNoticeDue, trialNoticeMessage, validateTrialPolicy } from './trial.ts'

const DAY = 86_400_000
const now = new Date('2026-12-01T12:00:00Z')
const endsIn = (days: number) => new Date(now.getTime() + days * DAY)

test('a policy: 1 to 90 days, free needs its plan, block does not', () => {
  assert.deepEqual(validateTrialPolicy({ days: 14, onExpiry: 'free', freePlanId: 'p1' }), { days: 14, onExpiry: 'free', freePlanId: 'p1' })
  assert.deepEqual(validateTrialPolicy({ days: 7, onExpiry: 'block', freePlanId: '' }), { days: 7, onExpiry: 'block', freePlanId: null })
  assert.throws(() => validateTrialPolicy({ days: 0, onExpiry: 'block', freePlanId: null }), InvalidTrialPolicyError)
  assert.throws(() => validateTrialPolicy({ days: 91, onExpiry: 'block', freePlanId: null }), InvalidTrialPolicyError)
  assert.throws(() => validateTrialPolicy({ days: 14, onExpiry: 'free', freePlanId: null }), /freePlanId/)
  assert.throws(() => validateTrialPolicy({ days: 14, onExpiry: 'delete', freePlanId: null }), /onExpiry/)
})

test('notices at 7, 3 and 1 days: the closest one due, none before 7 days or after the end', () => {
  assert.equal(trialNoticeDue(endsIn(8), now), null)
  assert.equal(trialNoticeDue(endsIn(7), now), 7)
  assert.equal(trialNoticeDue(endsIn(4), now), 7)
  assert.equal(trialNoticeDue(endsIn(3), now), 3)
  assert.equal(trialNoticeDue(endsIn(2), now), 3)
  assert.equal(trialNoticeDue(endsIn(1), now), 1)
  assert.equal(trialNoticeDue(new Date(now.getTime() + 60_000), now), 1)
  assert.equal(trialNoticeDue(now, now), null)
  assert.equal(trialNoticeDue(endsIn(-1), now), null)
})

test('the notice says when it ends and what happens after, as the policy says', () => {
  const free = trialNoticeMessage({ businessName: 'Barbería <Ana>', endsAt: new Date('2026-12-08T15:00:00Z'), daysLeft: 7, onExpiry: 'free', freePlanName: 'Gratis' })
  assert.equal(free.subject, 'Tu prueba de Barbería <Ana> termina en 7 días')
  assert.match(free.text, /8 de diciembre de 2026/)
  assert.match(free.text, /pasará al plan Gratis/)
  assert.match(free.html, /Barbería &lt;Ana&gt;/)
  const block = trialNoticeMessage({ businessName: 'Ana', endsAt: new Date('2026-12-08T15:00:00Z'), daysLeft: 1, onExpiry: 'block' })
  assert.equal(block.subject, 'Tu prueba de Ana termina mañana')
  assert.match(block.text, /solo lectura/)
})
