import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_RETRY_POLICY, nextAttemptAfterFailure, retryDelayMs } from './retry-policy.ts'

const policy = { baseDelayMs: 1_000, maxDelayMs: 5_000, maxAttempts: 5 }

test('backoff doubles after each failed attempt and stops at the cap', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((attempt) => retryDelayMs(policy, attempt)), [1_000, 2_000, 4_000, 5_000, 5_000])
})

test('a failed attempt is retried after the backoff until the last attempt, then gives up', () => {
  const now = new Date('2026-11-28T10:00:00Z')
  assert.equal(nextAttemptAfterFailure(policy, 1, now)?.toISOString(), '2026-11-28T10:00:01.000Z')
  assert.equal(nextAttemptAfterFailure(policy, 3, now)?.toISOString(), '2026-11-28T10:00:04.000Z')
  assert.equal(nextAttemptAfterFailure(policy, 5, now), null)
})

test('the default policy retries a few times over roughly half an hour', () => {
  const { baseDelayMs, maxAttempts } = DEFAULT_RETRY_POLICY
  assert.equal(baseDelayMs, 60_000)
  assert.equal(maxAttempts, 6)
})
