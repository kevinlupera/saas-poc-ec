import { sql } from 'drizzle-orm'
import type { Db } from './index.ts'

/**
 * Deletes Better Auth rate limit counters (`rate_limit`, one row per `ip|path`) last hit before
 * `before`. Better Auth deletes expired rows itself, but only when some window resets, so rows
 * are left behind once traffic stops (e.g. after a burst of forged IPs). Returns how many were deleted.
 */
export async function deleteStaleRateLimits(db: Db, before: Date): Promise<number> {
  const { rowCount } = await db.execute(sql`DELETE FROM rate_limit WHERE last_request < ${before.getTime()}`)
  return rowCount ?? 0
}
