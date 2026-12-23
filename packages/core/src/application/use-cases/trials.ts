import { PlanNotFoundError, TenantNotFoundError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import { InvalidTenantChangeError } from '../../domain/tenant.ts'
import { PlanNotFreeError, TrialNotAllowedError, TRIAL_NOTICE_DAYS, trialNoticeDue, trialNoticeMessage, validateTrialPolicy } from '../../domain/trial.ts'
import type { EnqueueNotification } from './enqueue-notification.ts'
import type { StoredTrialPolicy, TrialStore } from '../ports/out/trial-store.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

const DAY = 86_400_000

/** The history row also names the end date ("Prueba hasta AAAA-MM-DD: "), within its 500 characters. */
const MAX_REASON = 450

const reasonOf = (reason: unknown) => {
  const r = typeof reason === 'string' ? reason.trim() : ''
  if (!r || r.length > MAX_REASON) throw new InvalidTenantChangeError(`reason must have 1 to ${MAX_REASON} characters`)
  return r
}

export interface TrialRunResult {
  /** Notices queued in this run (an already queued notice is not counted again). */
  notices: number
  movedToFree: number
  blocked: number
  /** Notices or expiries that failed in this run; the next run tries them again. */
  failed: number
}

/**
 * SA-08: free plan and trial. Every staff member reads the policy; `platform:plans:manage` changes it and
 * `platform:tenants:manage` starts a trial. `run` is the scheduled job (notices, then expiries); staff can also start
 * it by hand. It is safe to run often: notices are idempotent and each expiry is re-checked under a lock.
 */
export function makeTrialUseCases(store: TrialStore, enqueue: EnqueueNotification, onJobError: (error: unknown, step: { tenantId: string | null; step: 'notice' | 'expiry' }) => void = () => {}) {
  return {
    async policy(principal: Principal): Promise<StoredTrialPolicy> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return store.getPolicy()
    },

    async setPolicy(principal: Principal, input: { days: unknown; onExpiry: unknown; freePlanId?: unknown }): Promise<StoredTrialPolicy> {
      authorizePlatformAction(principal, 'platform:plans:manage')
      const result = await store.setPolicy({ ...validateTrialPolicy(input), actorId: principal.id })
      if (result === 'plan_not_found') throw new PlanNotFoundError('Unknown plan')
      if (result === 'plan_not_free') throw new PlanNotFreeError('The free plan must cost 0')
      return store.getPolicy()
    },

    async startTrial(principal: Principal, tenantId: string, input: { planId: unknown; reason: unknown }, now = new Date()): Promise<{ endsAt: Date }> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const reason = reasonOf(input.reason)
      if (typeof input.planId !== 'string' || !input.planId) throw new PlanNotFoundError('Unknown plan')
      const { days } = await store.getPolicy()
      const endsAt = new Date(now.getTime() + days * DAY)
      const result = await store.startTrial(tenantId, { planId: input.planId, endsAt, actorId: principal.id, reason })
      if (result === 'plan_not_found') throw new PlanNotFoundError('Unknown plan')
      if (result === 'tenant_not_found') throw new TenantNotFoundError('Unknown tenant')
      if (result === 'trial_already_used' || result === 'paid_plan' || result === 'tenant_suspended') throw new TrialNotAllowedError(result)
      return { endsAt }
    },

    /** One job run. `principal` is staff starting it by hand (superadmin); the scheduler passes none. */
    async run(principal: Principal | null, now = new Date()): Promise<TrialRunResult> {
      if (principal) authorizePlatformAction(principal, 'platform:tenants:manage')
      const policy = await store.getPolicy()
      const result: TrialRunResult = { notices: 0, movedToFree: 0, blocked: 0, failed: 0 }
      // One business's failure (a deadlock, a bad address) must not hold back the others: count it and go on.
      let ending: Awaited<ReturnType<TrialStore['endingTrials']>> = []
      try {
        ending = await store.endingTrials(now, new Date(now.getTime() + TRIAL_NOTICE_DAYS[0] * DAY))
      } catch (error) {
        // No notices this run, but the expiries below still happen.
        result.failed++
        onJobError(error, { tenantId: null, step: 'notice' })
      }
      for (const trial of ending) {
        const due = trialNoticeDue(trial.endsAt, now)
        if (!due || !trial.ownerEmail) continue
        const message = trialNoticeMessage({
          businessName: trial.businessName,
          endsAt: trial.endsAt,
          now,
          // What `expire` will do, so the notice promises nothing else.
          nextPlanName: policy.onExpiry === 'free' ? (trial.preTrialPlanName ?? policy.freePlanName) : null,
          timeZone: trial.timeZone ?? undefined,
        })
        try {
          // One notice per threshold and trial: the key names both, so a later trial of the same business is not muted.
          const { created } = await enqueue(trial.tenantId, { idempotencyKey: `trial:${trial.endsAt.toISOString()}:notice-${due}d`, channel: 'email', to: trial.ownerEmail, ...message })
          if (created) result.notices++
        } catch (error) {
          result.failed++
          onJobError(error, { tenantId: trial.tenantId, step: 'notice' })
        }
      }
      let expired: Awaited<ReturnType<TrialStore['expiredTrials']>> = []
      try {
        expired = await store.expiredTrials(now)
      } catch (error) {
        // The notices above are kept and counted; the next run ends these trials.
        result.failed++
        onJobError(error, { tenantId: null, step: 'expiry' })
      }
      for (const trial of expired) {
        try {
          const outcome = await store.expire(trial.tenantId, trial.endsAt, { onExpiry: policy.onExpiry, freePlanId: policy.freePlanId })
          if (outcome === 'moved') result.movedToFree++
          if (outcome === 'blocked') result.blocked++
        } catch (error) {
          result.failed++
          onJobError(error, { tenantId: trial.tenantId, step: 'expiry' })
        }
      }
      return result
    },
  }
}

export type TrialUseCases = ReturnType<typeof makeTrialUseCases>
