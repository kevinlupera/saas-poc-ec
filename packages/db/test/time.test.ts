// Integration test for T-04 time storage: needs the local Postgres, migrated, with the app role
// (same setup as rls.test.ts). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq, sql } from 'drizzle-orm'
import pg from 'pg'
import { createDb, schema, withTenant, type Tx } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'
const TENANT_A = 'time-test-tenant-a'
const TENANT_B = 'time-test-tenant-b'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)

/** Runs `fn` as tenant `tenantId` with the session time zone set to `timeZone` (transaction-local). */
const inZone = <T>(tenantId: string, timeZone: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(app, tenantId, async (tx) => {
    await tx.execute(sql`select set_config('TimeZone', ${timeZone}, true)`)
    return fn(tx)
  })

/** Drizzle wraps the pg error: the violated constraint is on `cause`. */
const violates = (constraint: string) => (err: unknown) => (err as { cause?: { constraint?: string } }).cause?.constraint === constraint

const cleanup = () => owner.query('delete from location where tenant_id in ($1, $2)', [TENANT_A, TENANT_B])

before(async () => {
  await owner.connect()
  await cleanup()
})

after(async () => {
  try {
    await cleanup()
  } finally {
    await owner.end()
    await app.$client.end()
  }
})

test('every timestamp column of the scheduling tables is timestamptz', async () => {
  const { rows } = await owner.query(`
    select table_name, column_name, data_type from information_schema.columns
    where table_schema = 'public' and table_name in ('location', 'schedule_rule') and data_type like 'timestamp%'`)
  assert.ok(rows.length > 0)
  assert.deepEqual(
    rows.filter((r) => r.data_type !== 'timestamp with time zone'),
    [],
  )
})

test('a stored instant reads back identical under a different session TimeZone', async () => {
  const instant = new Date('2026-03-08T07:30:00Z')
  const [loc] = await inZone(TENANT_A, 'America/New_York', (tx) =>
    tx.insert(schema.location).values({ tenantId: TENANT_A, name: 'Centro', createdAt: instant }).returning(),
  )
  const read = await inZone(TENANT_A, 'Asia/Tokyo', async (tx) => {
    const [row] = await tx.select().from(schema.location).where(eq(schema.location.id, loc.id))
    const { rows } = await tx.execute(sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as utc from location where id = ${loc.id}`)
    return { createdAt: row.createdAt, utc: rows[0].utc }
  })
  assert.equal(read.createdAt.toISOString(), instant.toISOString())
  assert.equal(read.utc, '2026-03-08 07:30:00')
})

test('a location defaults to America/Guayaquil', async () => {
  const [loc] = await withTenant(app, TENANT_A, (tx) => tx.insert(schema.location).values({ tenantId: TENANT_A, name: 'Norte' }).returning())
  assert.equal(loc.timeZone, 'America/Guayaquil')
})

test('schedule rules keep the local wall time of the location, whatever the session TimeZone', async () => {
  const [loc] = await withTenant(app, TENANT_A, (tx) => tx.insert(schema.location).values({ tenantId: TENANT_A, name: 'Sur' }).returning())
  await inZone(TENANT_A, 'Asia/Tokyo', (tx) =>
    tx.insert(schema.scheduleRule).values({ tenantId: TENANT_A, locationId: loc.id, weekday: 1, startTime: '09:00', endTime: '17:30' }),
  )
  const [rule] = await inZone(TENANT_A, 'America/New_York', (tx) =>
    tx.select().from(schema.scheduleRule).where(eq(schema.scheduleRule.locationId, loc.id)),
  )
  assert.deepEqual({ weekday: rule.weekday, startTime: rule.startTime, endTime: rule.endTime }, { weekday: 1, startTime: '09:00:00', endTime: '17:30:00' })
  const { rows } = await owner.query(`
    select column_name, data_type from information_schema.columns
    where table_schema = 'public' and table_name = 'schedule_rule' and column_name in ('start_time', 'end_time')`)
  assert.deepEqual(new Set(rows.map((r) => r.data_type)), new Set(['time without time zone']))
})

test('changing the zone of a location keeps its rules local and its stored instants unchanged', async () => {
  const createdAt = new Date('2026-03-01T12:00:00Z')
  const [loc] = await withTenant(app, TENANT_A, (tx) =>
    tx.insert(schema.location).values({ tenantId: TENANT_A, name: 'Este', createdAt }).returning(),
  )
  // Monday 2026-03-09 (after the US spring-forward) at the rule's local start time, as a UTC instant.
  const ruleStartUtc = (tx: Tx) =>
    tx.execute(sql`
      select to_char((date '2026-03-09' + r.start_time) at time zone l.time_zone at time zone 'UTC', 'HH24:MI') as utc
      from schedule_rule r join location l on l.tenant_id = r.tenant_id and l.id = r.location_id
      where r.location_id = ${loc.id}`)

  const before = await withTenant(app, TENANT_A, async (tx) => {
    await tx.insert(schema.scheduleRule).values({ tenantId: TENANT_A, locationId: loc.id, weekday: 1, startTime: '09:00', endTime: '17:00' })
    return (await ruleStartUtc(tx)).rows[0].utc
  })
  const afterChange = await withTenant(app, TENANT_A, async (tx) => {
    await tx.update(schema.location).set({ timeZone: 'America/New_York' }).where(eq(schema.location.id, loc.id))
    const [rule] = await tx.select().from(schema.scheduleRule).where(eq(schema.scheduleRule.locationId, loc.id))
    const [row] = await tx.select().from(schema.location).where(eq(schema.location.id, loc.id))
    return { utc: (await ruleStartUtc(tx)).rows[0].utc, startTime: rule.startTime, createdAt: row.createdAt }
  })
  assert.equal(before, '14:00') // 09:00 in Guayaquil (UTC-5)
  assert.equal(afterChange.utc, '13:00') // 09:00 in New York (EDT, UTC-4)
  assert.equal(afterChange.startTime, '09:00:00')
  assert.equal(afterChange.createdAt.toISOString(), createdAt.toISOString())
})

test('a schedule rule needs a weekday 0..6 and a start before its end', async () => {
  const [loc] = await withTenant(app, TENANT_A, (tx) => tx.insert(schema.location).values({ tenantId: TENANT_A, name: 'Oeste' }).returning())
  const insert = (weekday: number, startTime: string, endTime: string) =>
    withTenant(app, TENANT_A, (tx) => tx.insert(schema.scheduleRule).values({ tenantId: TENANT_A, locationId: loc.id, weekday, startTime, endTime }))
  await assert.rejects(insert(1, '17:00', '09:00'), violates('schedule_rule_start_before_end'))
  await assert.rejects(insert(1, '09:00', '09:00'), violates('schedule_rule_start_before_end'))
  await assert.rejects(insert(7, '09:00', '17:00'), violates('schedule_rule_weekday_range'))
  await assert.rejects(insert(-1, '09:00', '17:00'), violates('schedule_rule_weekday_range'))
  await insert(0, '00:00', '23:59:59')
})

test('a tenant cannot attach a schedule rule to another tenant location', async () => {
  const [loc] = await withTenant(app, TENANT_A, (tx) => tx.insert(schema.location).values({ tenantId: TENANT_A, name: 'Privada' }).returning())
  await assert.rejects(
    withTenant(app, TENANT_B, (tx) =>
      tx.insert(schema.scheduleRule).values({ tenantId: TENANT_B, locationId: loc.id, weekday: 1, startTime: '09:00', endTime: '17:00' }),
    ),
    violates('schedule_rule_location_fk'),
  )
})
