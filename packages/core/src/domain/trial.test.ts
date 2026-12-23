import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidTrialPolicyError, trialNoticeDue, trialNoticeMessage, validateTrialPolicy } from './trial.ts'

const DAY = 86_400_000
const now = new Date('2026-12-01T12:00:00Z')
const endsIn = (days: number) => new Date(now.getTime() + days * DAY)

test('a policy: 1 to 90 days, and always a free plan to land on', () => {
  assert.deepEqual(validateTrialPolicy({ days: 14, onExpiry: 'free', freePlanId: 'p1' }), { days: 14, onExpiry: 'free', freePlanId: 'p1' })
  assert.deepEqual(validateTrialPolicy({ days: 7, onExpiry: 'block', freePlanId: 'p1' }), { days: 7, onExpiry: 'block', freePlanId: 'p1' })
  assert.throws(() => validateTrialPolicy({ days: 7, onExpiry: 'block', freePlanId: '' }), /freePlanId/)
  assert.throws(() => validateTrialPolicy({ days: 0, onExpiry: 'block', freePlanId: 'p1' }), InvalidTrialPolicyError)
  assert.throws(() => validateTrialPolicy({ days: 91, onExpiry: 'block', freePlanId: 'p1' }), InvalidTrialPolicyError)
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

test('the notice says the time actually left, the date in the business zone, and what happens after', () => {
  const free = trialNoticeMessage({ businessName: 'Barbería <Ana>', endsAt: new Date('2026-12-08T15:00:00Z'), now: new Date('2026-12-01T15:00:00Z'), nextPlanName: 'Gratis' })
  assert.equal(free.subject, 'Tu prueba de Barbería <Ana> termina en 7 días')
  assert.match(free.text, /8 de diciembre de 2026/)
  assert.match(free.text, /pasará al plan Gratis/)
  assert.match(free.html, /Barbería &lt;Ana&gt;/)
  // Due at the 3-day threshold, but about two days are left: it says 2, never 3.
  const late = trialNoticeMessage({ businessName: 'Ana', endsAt: new Date('2026-12-08T15:00:00Z'), now: new Date('2026-12-06T15:00:05Z'), nextPlanName: null })
  assert.equal(late.subject, 'Tu prueba de Ana termina en 2 días')
  assert.match(late.text, /solo lectura/)
  const soon = trialNoticeMessage({ businessName: 'Ana', endsAt: new Date('2026-12-08T15:00:00Z'), now: new Date('2026-12-08T14:30:00Z'), nextPlanName: null })
  assert.equal(soon.subject, 'Tu prueba de Ana termina en menos de un día')
  // Six and a half days left reads 6, never 7.
  assert.equal(trialNoticeMessage({ businessName: 'Ana', endsAt: new Date('2026-12-08T15:00:00Z'), now: new Date('2026-12-02T03:00:00Z'), nextPlanName: null }).subject, 'Tu prueba de Ana termina en 6 días')
  assert.equal(trialNoticeMessage({ businessName: 'Ana', endsAt: new Date('2026-12-08T15:00:00Z'), now: new Date('2026-12-07T15:00:00Z'), nextPlanName: null }).subject, 'Tu prueba de Ana termina en 1 día')
  // 03:00 UTC on the 8th is still the 7th in Guayaquil, already the 8th in Madrid; an unknown zone falls back.
  const at = { businessName: 'Ana', endsAt: new Date('2026-12-08T03:00:00Z'), now: new Date('2026-12-05T03:00:00Z'), nextPlanName: null }
  assert.match(trialNoticeMessage(at).text, /7 de diciembre/)
  assert.match(trialNoticeMessage({ ...at, timeZone: 'Europe/Madrid' }).text, /8 de diciembre/)
  assert.match(trialNoticeMessage({ ...at, timeZone: 'Mars/Base' }).text, /7 de diciembre/)
})
