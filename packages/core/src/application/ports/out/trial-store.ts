import type { TrialExpiryAction, TrialPolicy } from '../../../domain/trial.ts'

export interface StoredTrialPolicy extends TrialPolicy {
  /** Name of the free plan, for the notices; null without one. */
  freePlanName: string | null
  updatedAt: Date
  updatedBy: string
}

export interface EndingTrial {
  tenantId: string
  businessName: string
  endsAt: Date
  /** The owner's email, where notices go; null if the business has no owner. */
  ownerEmail: string | null
}

/** Driven port: the trial policy and businesses on trial (SA-08). Platform data: callers authorize first. */
export interface TrialStore {
  getPolicy(): Promise<StoredTrialPolicy>
  setPolicy(policy: TrialPolicy & { actorId: string }): Promise<'ok' | 'plan_not_found' | 'plan_not_free'>
  /**
   * Puts a business on trial on a plan's current version until `endsAt`, with a history row. One trial per business:
   * `'trial_already_used'` if it ever had one.
   */
  startTrial(tenantId: string, input: { planId: string; endsAt: Date; actorId: string; reason: string }): Promise<'ok' | 'plan_not_found' | 'tenant_not_found' | 'trial_already_used'>
  /** Trials that end after `now` and up to `until`. */
  endingTrials(now: Date, until: Date): Promise<EndingTrial[]>
  /** Trials that ended at or before `now`. */
  expiredTrials(now: Date): Promise<{ tenantId: string; endsAt: Date }[]>
  /**
   * Ends one trial as the policy says, re-checked under a lock: `'skipped'` if it is no longer that trial (staff
   * changed the plan meanwhile). `free` moves it to the free plan's current version; `block` suspends it.
   */
  expire(tenantId: string, endsAt: Date, action: { onExpiry: TrialExpiryAction; freePlanId: string | null }): Promise<'moved' | 'blocked' | 'skipped'>
}
