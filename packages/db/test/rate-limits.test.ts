// Integration test: needs the local Postgres (see rls.test.ts). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import pg from 'pg'
import { createDb } from '../src/index.ts'
import { deleteStaleRateLimits } from '../src/rate-limits.ts'

const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'
const db = createDb(APP_URL)
const client = new pg.Client({ connectionString: APP_URL })
const run = `t${Date.now()}`

after(async () => {
  await client.query('DELETE FROM rate_limit WHERE key LIKE $1', [`${run}-%`])
  await client.end()
  await db.$client.end()
})

test('deletes rate limit counters whose last request is older than the cutoff', async () => {
  await client.connect()
  const insert = (key: string, lastRequest: number) =>
    client.query('INSERT INTO rate_limit (id, key, count, last_request) VALUES ($1, $1, 1, $2)', [`${run}-${key}`, lastRequest])
  await insert('stale', Date.now() - 2 * 86_400_000)
  await insert('fresh', Date.now())

  await deleteStaleRateLimits(db, new Date(Date.now() - 86_400_000))

  const { rows } = await client.query('SELECT key FROM rate_limit WHERE key LIKE $1', [`${run}-%`])
  assert.deepEqual(rows.map((r) => r.key), [`${run}-fresh`])
})
