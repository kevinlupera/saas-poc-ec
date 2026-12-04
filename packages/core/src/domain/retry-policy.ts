/** Exponential backoff for queued work: `baseDelayMs * 2^(attempt - 1)`, capped at `maxDelayMs`. */
export interface RetryPolicy {
  baseDelayMs: number
  maxDelayMs: number
  /** Attempts in total (the first send included). After the last one fails the work is given up. */
  maxAttempts: number
}

/** 1, 2, 4, 8 and 16 minutes between six attempts (about 31 minutes), never more than one hour apart. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = { baseDelayMs: 60_000, maxDelayMs: 3_600_000, maxAttempts: 6 }

/** Delay before the attempt that follows failed attempt number `attempt` (1-based). */
export function retryDelayMs(policy: RetryPolicy, attempt: number): number {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1))
}

/** When to try again after attempt `attempt` failed, or null when it was the last one allowed. */
export function nextAttemptAfterFailure(policy: RetryPolicy, attempt: number, now: Date): Date | null {
  if (attempt >= policy.maxAttempts) return null
  return new Date(now.getTime() + retryDelayMs(policy, attempt))
}
