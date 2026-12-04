// Periodic cleanup: dynamically registered OAuth clients that never got a token (30 days after
// registration) and rate limit counters idle for a day (the longest limiter window is one hour;
// Better Auth only prunes them when a window resets, so they linger once traffic stops).
// Run periodically: `pnpm --filter @saas/db db:cleanup` (NITRO_DATABASE_URL, the runtime role, is enough).
import { createDb } from './index.ts'
import { deleteUnusedDynamicClients } from './oauth-clients.ts'
import { deleteStaleRateLimits } from './rate-limits.ts'

const DAY = 86_400_000
const db = createDb(process.env.NITRO_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas')
try {
  const deleted = await deleteUnusedDynamicClients(db, new Date(Date.now() - 30 * DAY))
  console.log(JSON.stringify({ level: 'info', msg: 'unused dynamic oauth clients deleted', count: deleted.length, clientIds: deleted }))
  const rateLimits = await deleteStaleRateLimits(db, new Date(Date.now() - DAY))
  console.log(JSON.stringify({ level: 'info', msg: 'stale rate limit counters deleted', count: rateLimits }))
} finally {
  await db.$client.end()
}
