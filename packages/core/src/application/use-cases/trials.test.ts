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
const policy: StoredTrialPolicy = { days: 14, onExpiry: 'free', freePlanId: 'free-1', freePlanName: 'Gratis', updatedAt: new Date(0), updatedBy: 'migration' }

function setup(over: Partial<TrialStore> = {}) {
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
      { tenantId: 't1', businessName: 'Ana', endsAt: new Date(now.getTime() + 2 * DAY), ownerEmail: 'ana@example.test' },
      { tenantId: 't2', businessName: 'Sin dueño', endsAt: new Date(now.getTime() + DAY / 2), ownerEmail: null },
      { tenantId: 't3', businessName: 'Lejos', endsAt: new Date(now.getTime() + 6.5 * DAY), ownerEmail: 'lejos@example.test' },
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
  const enqueue: EnqueueNotification = async (tenantId, n) => {
    const created = !keys.has(`${tenantId}/${n.idempotencyKey}`)
    keys.add(`${tenantId}/${n.idempotencyKey}`)
    if (created) queued.push([tenantId, n])
    return { notification: {} as never, created }
  }
  return { trials: makeTrialUseCases(store, enqueue), calls, queued }
}

test('every staff role reads the policy; only superadmin changes it or starts a trial', async () => {
  const { trials, calls } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) assert.equal((await trials.policy(staff(role))).days, 14)
  await assert.rejects(trials.policy(owner), ForbiddenError)
  for (const p of [staff('soporte'), staff('finanzas'), owner]) {
    await assert.rejects(trials.setPolicy(p, { days: 7, onExpiry: 'block', freePlanId: null }), ForbiddenError)
    await assert.rejects(trials.startTrial(p, 't1', { planId: 'pro', reason: 'r' }), ForbiddenError)
    await assert.rejects(trials.run(p, now), ForbiddenError)
  }
  assert.deepEqual(calls, [])
})

test('setPolicy: the store says when the free plan is unknown or costs money', async () => {
  await assert.rejects(setup({ setPolicy: async () => 'plan_not_free' }).trials.setPolicy(staff('superadmin'), { days: 7, onExpiry: 'free', freePlanId: 'pro' }), PlanNotFreeError)
  await assert.rejects(setup({ setPolicy: async () => 'plan_not_found' }).trials.setPolicy(staff('superadmin'), { days: 7, onExpiry: 'free', freePlanId: 'x' }), PlanNotFoundError)
  const { trials, calls } = setup()
  await trials.setPolicy(staff('superadmin'), { days: 30, onExpiry: 'block', freePlanId: null })
  assert.deepEqual(calls, [['setPolicy', { days: 30, onExpiry: 'block', freePlanId: null, actorId: 'id-superadmin' }]])
})

test('startTrial lasts the policy days, needs a reason, and one trial per business', async () => {
  const { trials, calls } = setup()
  assert.deepEqual(await trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: ' Demo ' }, now), { endsAt: new Date(now.getTime() + 14 * DAY) })
  assert.deepEqual(calls, [['startTrial', 't1', { planId: 'pro', endsAt: new Date(now.getTime() + 14 * DAY), actorId: 'id-superadmin', reason: 'Demo' }]])
  await assert.rejects(trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: '' }), InvalidTenantChangeError)
  await assert.rejects(setup({ startTrial: async () => 'trial_already_used' }).trials.startTrial(staff('superadmin'), 't1', { planId: 'pro', reason: 'r' }), TrialNotAllowedError)
  await assert.rejects(setup({ startTrial: async () => 'tenant_not_found' }).trials.startTrial(staff('superadmin'), 't9', { planId: 'pro', reason: 'r' }), TenantNotFoundError)
})

test('a run queues each due notice once, to the owner, then ends expired trials as the policy says', async () => {
  const { trials, queued, calls } = setup()
  assert.deepEqual(await trials.run(null, now), { notices: 2, movedToFree: 1, blocked: 0 })
  assert.deepEqual(
    queued.map(([t, n]) => [t, n.to, n.idempotencyKey]),
    [
      ['t1', 'ana@example.test', `trial:${new Date(now.getTime() + 2 * DAY).toISOString()}:notice-3d`],
      ['t3', 'lejos@example.test', `trial:${new Date(now.getTime() + 6.5 * DAY).toISOString()}:notice-7d`],
    ],
  )
  assert.match(queued[0]![1].subject, /Ana termina en 3 días/)
  assert.deepEqual(calls.map((c) => [c[0], c[1], c[3]]), [
    ['expire', 't4', { onExpiry: 'free', freePlanId: 'free-1' }],
    ['expire', 't5', { onExpiry: 'free', freePlanId: 'free-1' }],
  ])
  // A second run in the same window queues nothing new.
  assert.equal((await trials.run(staff('superadmin'), now)).notices, 0)
})
