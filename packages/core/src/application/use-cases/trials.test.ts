import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlanNotFoundError, TenantNotFoundError } from '../../domain/plan.ts'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { InvalidTenantChangeError } from '../../domain/tenant.ts'
import { PlanNotFreeError, TrialNotAllowedError } from '../../domain/trial.ts'
import { ForbiddenError } from '../errors.ts'
import type { NewNotification } from '../ports/out/notification-queue.ts'
import type { StoredTrialPolicy, TrialStore } from '../ports/out/trial-store.ts'
import type { EnqueueNotification } from './enqueue-notification.ts'
import { makeTrialUseCases } from './trials.ts'

const DAY = 86_400_000
const now = new Date('2026-12-01T12:00:00Z')
const staff = (role: string): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled: true }) })
const owner: Principal = { kind: 'user', id: 'owner', tenantId: 't1', role: 'owner' }
const policy: StoredTrialPolicy = { days: 14, onExpiry: 'free', freePlanId: 'free-1', freePlanName: 'Gratis', freePlanIsFree: true, updatedAt: new Date(0), updatedBy: 'migration' }

function setup(over: Partial<TrialStore> = {}, failEnqueueFor?: string) {
  const calls: unknown[][] = []
  const queued: [string, NewNotification][] = []
  const keys = new Set<string>()
  const store: TrialStore = {
    getPolicy: async () => policy,
    setPolicy: async (p) => {
      calls.push(['setPolicy', p])
      return 'ok'
    },
    startTrial: async (tenantId, input) => {
      calls.push(['startTrial', tenantId, input])
      return 'ok'
    },
    endingTrials: async () => [
      { tenantId: 't1', businessName: 'Ana', endsAt: new Date(now.getTime() + 2 * DAY), ownerEmail: 'ana@example.test', timeZone: 'America/Guayaquil', preTrialPlanName: null },
      { tenantId: 't2', businessName: 'Sin dueño', endsAt: new Date(now.getTime() + DAY / 2), ownerEmail: null, timeZone: null, preTrialPlanName: null },
      { tenantId: 't3', businessName: 'Lejos', endsAt: new Date(now.getTime() + 6.5 * DAY), ownerEmail: 'lejos@example.test', timeZone: null, preTrialPlanName: 'Socio' },
    ],
    expiredTrials: async () => [
      { tenantId: 't4', endsAt: new Date(now.getTime() - DAY) },
      { tenantId: 't5', endsAt: new Date(now.getTime() - 1) },
    ],
    expire: async (tenantId, endsAt, action) => {
      calls.push(['expire', tenantId, endsAt, action])
      return tenantId === 't4' ? 'moved' : 'skipped'
    },
    ...over,
  }
  const errors: unknown[][] = []
  const enqueue: EnqueueNotification = async (tenantId, n) => {
    if (tenantId === failEnqueueFor) throw new Error('queue down')
    const created = !keys.has(`${tenantId}/${n.idempotencyKey}`)
    keys.add(`${tenantId}/${n.idempotencyKey}`)
    if (created) queued.push([tenantId, n])
    return { notification: {} as never, created }
  }
  return { trials: makeTrialUseCases(store, enqueue, (e, step) => errors.push([(e as Error).message, step])), calls, queued, errors }
}

test('every staff role reads the policy; only superadmin changes it or starts a trial', async () => {
  const { trials, calls } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.equal((await trials.policy(staff(role))).days, 14)
  await assert.rejects(trials.policy(owner), ForbiddenError)
  for (const p of [staff('soporte'), staff('finanzas'), owner]) {
    await assert.rejects(trials.setPolicy(p, { days: 7, onExpiry: 'block', freePlanId: 'free-1' }), ForbiddenError)
    await assert.rejects(trials.startTrial(p, 't1', { planId: 'pro', reason: 'r' }), ForbiddenError)
    await assert.rejects(trials.run(p, now), ForbiddenError)
  }
  assert.deepEqual(calls, [])
})

test('setPolicy: the store says when the free plan is unknown or costs money', async () => {
  await assert.rejects(setup({ setPolicy: async () => 'plan_not_free' }).trials.setPolicy(staff('superadmin'), { days: 7, onExpiry: 'free', freePlanId: 'pro' }), PlanNotFreeError)
  await assert.rejects(setup({ setPolicy: async () => 'plan_not_found' }).trials.setPolicy(staff('superadmin'), { days: 7, onExpiry: 'free', freePlanId: 'x' }), PlanNotFoundError)
  const { trials, calls } = setup()
  await trials.setPolicy(staff('superadmin'), { days: 30, onExpiry: 'block', freePlanId: 'free-1' })
  assert.deepEqual(calls, [['setPolicy', { days: 30, onExpiry: 'block', freePlanId: 'free-1', actorId: 'id-superadmin' }]])
})

test('startTrial lasts the policy days, needs a reason, and one trial per business', async () => {
  const { trials, calls } = setup()
  assert.deepEqual(await trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: ' Demo ' }, now), { endsAt: new Date(now.getTime() + 14 * DAY) })
  assert.deepEqual(calls, [['startTrial', 't1', { planId: 'pro', endsAt: new Date(now.getTime() + 14 * DAY), actorId: 'id-superadmin', reason: 'Demo' }]])
  await assert.rejects(trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: '' }), InvalidTenantChangeError)
  for (const refusal of ['trial_already_used', 'paid_plan', 'tenant_suspended'] as const) {
    await assert.rejects(setup({ startTrial: async () => refusal }).trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: 'r' }), (e: unknown) => e instanceof TrialNotAllowedError && e.code === refusal)
  }
  await assert.rejects(setup({ startTrial: async () => 'tenant_not_found' }).trials.startTrial(staff('superadmin'), 't9', { planId: 'pro', reason: 'r' }), TenantNotFoundError)
})

test('a run queues each due notice once, to the owner, then ends expired trials as the policy says', async () => {
  const { trials, queued, calls } = setup()
  assert.deepEqual(await trials.run(null, now), { notices: 2, movedToFree: 1, blocked: 0, failed: 0 })
  assert.deepEqual(
    queued.map(([t, n]) => [t, n.to, n.idempotencyKey]),
    [
      ['t1', 'ana@example.test', `trial:${new Date(now.getTime() + 2 * DAY).toISOString()}:notice-3d`],
      ['t3', 'lejos@example.test', `trial:${new Date(now.getTime() + 6.5 * DAY).toISOString()}:notice-7d`],
    ],
  )
  assert.match(queued[0]![1].subject, /Ana termina en 2 días/)
  // Each notice names the plan the business will really be on: its own free plan when it had one.
  assert.match(queued[0]![1].text, /pasará al plan Gratis/)
  assert.match(queued[1]![1].text, /pasará al plan Socio/)
  assert.deepEqual(calls.map((c) => [c[0], c[1], c[3]]), [
    ['expire', 't4', { onExpiry: 'free', freePlanId: 'free-1' }],
    ['expire', 't5', { onExpiry: 'free', freePlanId: 'free-1' }],
  ])
  // A second run in the same window queues nothing new.
  assert.equal((await trials.run(staff('superadmin'), now)).notices, 0)
})

test('one failing business does not stop the run: it is counted, reported, and the others go on', async () => {
  const { trials, queued, calls, errors } = setup(
    {
      expire: async (tenantId) => {
        if (tenantId === 't4') throw new Error('deadlock')
        calls.push(['expire', tenantId])
        return 'blocked'
      },
    },
    't1',
  )
  assert.deepEqual(await trials.run(null, now), { notices: 1, movedToFree: 0, blocked: 1, failed: 2 })
  assert.deepEqual(queued.map(([t]) => t), ['t3'])
  assert.deepEqual(calls, [['expire', 't5']])
  assert.deepEqual(errors, [
    ['queue down', { tenantId: 't1', step: 'notice' }],
    ['deadlock', { tenantId: 't4', step: 'expiry' }],
  ])
})

test('with block, the notice promises read-only', async () => {
  const { trials, queued } = setup({ getPolicy: async () => ({ ...policy, onExpiry: 'block' as const }) })
  await trials.run(null, now)
  assert.match(queued[0]![1].text, /solo lectura/)
})

test('a failed read of the ending trials skips the notices, not the expiries', async () => {
  const { trials, calls, errors } = setup({
    endingTrials: async () => {
      throw new Error('db down')
    },
  })
  assert.deepEqual(await trials.run(null, now), { notices: 0, movedToFree: 1, blocked: 0, failed: 1 })
  assert.equal(calls.length, 2)
  assert.deepEqual(errors, [['db down', { tenantId: null, step: 'notice' }]])
})

test('a failed read of the expired trials keeps the notices and their count', async () => {
  const { trials, errors } = setup({
    expiredTrials: async () => {
      throw new Error('db down')
    },
  })
  assert.deepEqual(await trials.run(null, now), { notices: 2, movedToFree: 0, blocked: 0, failed: 1 })
  assert.deepEqual(errors, [['db down', { tenantId: null, step: 'expiry' }]])
})

test('a reason leaves room for the end date in the history', async () => {
  const { trials } = setup()
  await assert.rejects(trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: 'x'.repeat(451) }), /450/)
  await trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: 'x'.repeat(450) })
})
