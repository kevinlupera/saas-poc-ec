import type { TrialExpiryAction, TrialPolicy } from '../../../domain/trial.ts'

export interface StoredTrialPolicy extends TrialPolicy {
  /** Name of the free plan, for the notices; null without one. */
  freePlanName: string | null
  /** Whether the free plan's current version still costs 0; if not, trials that would move to it end read-only. */
  freePlanIsFree: boolean
  updatedAt: Date
  updatedBy: string
}

export interface EndingTrial {
  tenantId: string
  businessName: string
  endsAt: Date
  /** The owner's email, where notices go; null if the business has no owner. */
  ownerEmail: string | null
  /** The business's time zone (its first location's), for the date in the notice; null without one or unreadable. */
  timeZone: string | null
  /** The plan it had before the trial (one that costs 0), which it goes back to at the end; null without one. */
  preTrialPlanName: string | null
}

/** Driven port: the trial policy and businesses on trial (SA-08). Platform data: callers authorize first. */
export interface TrialStore {
  getPolicy(): Promise<StoredTrialPolicy>
  setPolicy(policy: TrialPolicy & { actorId: string }): Promise<'ok' | 'plan_not_found' | 'plan_not_free'>
  /**
   * Puts a business on trial on a plan's current version until `endsAt`, with a history row. Only a business with
   * no plan or on a plan that costs 0 (`'paid_plan'` otherwise), not suspended, and once (`'trial_already_used'`).
   */
  startTrial(
    tenantId: string,
    input: { planId: string; endsAt: Date; actorId: string; reason: string },
  ): Promise<'ok' | 'plan_not_found' | 'tenant_not_found' | 'trial_already_used' | 'paid_plan' | 'tenant_suspended'>
  /** Trials that end after `now` and up to `until`. */
  endingTrials(now: Date, until: Date): Promise<EndingTrial[]>
  /** Trials that ended at or before `now`. */
  expiredTrials(now: Date): Promise<{ tenantId: string; endsAt: Date }[]>
  /**
   * Ends one trial as the policy says, re-checked under a lock: `'skipped'` if it is no longer that trial (staff
   * changed the plan meanwhile). `free` moves it back to the plan it had before the trial (it cost 0), or else to the
   * free plan's current version if that still costs 0. Otherwise (`block`, or no such plan) it goes back to its
   * pre-trial plan, or to no plan, and is suspended: it never stays on the trial's plan or lands on a paid one.
   */
  expire(tenantId: string, endsAt: Date, action: { onExpiry: TrialExpiryAction; freePlanId: string | null }): Promise<'moved' | 'blocked' | 'skipped'>
}
