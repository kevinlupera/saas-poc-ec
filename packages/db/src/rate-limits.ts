import { sql } from 'drizzle-orm'
import type { Db } from './index.ts'

/**
 * Deletes Better Auth rate limit counters (`rate_limit`, one row per `ip|path`) last hit before
 * `before`. Nothing else removes them, so each new IP adds a row for good. Returns how many were deleted.
 */
export async function deleteStaleRateLimits(db: Db, before: Date): Promise<number> {
  const { rowCount } = await db.execute(sql`DELETE FROM rate_limit WHERE last_request < ${before.getTime()}`)
  return rowCount ?? 0
}
