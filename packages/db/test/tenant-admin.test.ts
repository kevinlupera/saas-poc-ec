// Integration test (SA-01): the tenant list for platform staff. Needs the local Postgres (`docker compose up -d`,
// `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makePlanCatalog, makeTenantAdmin, type TenantListFilterRow } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const admin = makeTenantAdmin(app)
const catalog = makePlanCatalog(app)
// Unique marker in every name, slug and email: other tests' rows never match the searches below.
const run = `r${randomUUID().slice(0, 8)}`
const orgs: string[] = []
const users: string[] = []
const plans: string[] = []
const terms = { priceCents: 0, currency: 'USD', maxProfessionals: null, maxLocations: null, maxBookingsPerMonth: null, whatsappCredits: 0, smsCredits: 0, modules: [] }

async function addUser(email: string) {
  const id = `u-${randomUUID()}`
  await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, true, now(), now())', [id, 'U', email])
  users.push(id)
  return id
}

/** An organization created `daysAgo` days ago, with optional owners (in order) and members. */
async function org(name: string, opts: { daysAgo?: number; owners?: string[]; members?: string[]; vertical?: string; suspended?: boolean } = {}) {
  const id = `org-${randomUUID()}`
  await owner.query(`INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $2, $3, now() - make_interval(days => $4))`, [
    id,
    `${name} ${run}`,
    `${name.toLowerCase().replace(/\s+/g, '-')}-${run}`,
    opts.daysAgo ?? 0,
  ])
  orgs.push(id)
  let i = 0
  for (const [emails, role] of [
    [opts.owners ?? [], 'owner'],
    [opts.members ?? [], 'admin'],
  ] as const) {
    for (const email of emails) {
      const userId = await addUser(email)
      await owner.query(`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`, [
        `m-${randomUUID()}`,
        id,
        userId,
        role,
        i++,
      ])
    }
  }
  if (opts.vertical !== undefined || opts.suspended) {
    await owner.query('INSERT INTO tenant_account (organization_id, vertical, suspended_at) VALUES ($1, $2, $3)', [id, opts.vertical ?? null, opts.suspended ? new Date() : null])
  }
  return id
}

const list = (over: Partial<TenantListFilterRow> = {}) => admin.list({ page: 1, pageSize: 100, query: run, ...over })
const names = async (over: Partial<TenantListFilterRow> = {}) => (await list(over)).items.map((t) => t.name.replace(` ${run}`, ''))

let pro: { id: string; currentVersion: string }
let basic: { id: string }

before(async () => {
  await owner.connect()
  const p = await catalog.create({ code: `pro-${run}`, name: 'Pro', terms, actorId: 's' })
  const b = await catalog.create({ code: `basic-${run}`, name: 'Basic', terms, actorId: 's' })
  if (p === 'code_taken' || b === 'code_taken') throw new Error('plan codes collide')
  plans.push(p.id, b.id)
  pro = { id: p.id, currentVersion: p.current.id }
  basic = { id: b.id }

  const alpha = await org('Alpha Barber', { daysAgo: 3, owners: [`ana-${run}@example.test`], vertical: 'barberia' })
  const beta = await org('Beta Clinic', { daysAgo: 2, owners: [`bob-${run}@example.test`, `carla-${run}@example.test`], members: [`dan-${run}@example.test`], vertical: 'consultorio' })
  const gamma = await org('Gamma 50% off', { daysAgo: 1, vertical: 'barberia', suspended: true })
  await org('Delta', { daysAgo: 0 })
  await catalog.assignPlan(alpha, p.id, { actorId: 's', reason: 'r' })
  await catalog.assignPlan(beta, b.id, { actorId: 's', reason: 'r' })
  await catalog.assignPlan(gamma, p.id, { actorId: 's', reason: 'r' })
  await owner.query("UPDATE tenant_subscription SET status = 'trial' WHERE organization_id = $1", [beta])
  // Pro gets a new version: Alpha and Gamma stay on version 1, now outdated.
  await catalog.publishVersion(p.id, { name: 'Pro', terms: { ...terms, priceCents: 100 }, actorId: 's' })
})

after(async () => {
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM subscription_event WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM tenant_subscription WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM tenant_account WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM member WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [orgs])
  await owner.query('DELETE FROM "user" WHERE id = ANY($1)', [users])
  await owner.query('DELETE FROM plan_version WHERE plan_id = ANY($1)', [plans])
  await owner.query('DELETE FROM plan WHERE id = ANY($1)', [plans])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('newest first, with plan, status, vertical and the first owner', async () => {
  const page = await list()
  assert.deepEqual(
    page.items.map((t) => [t.name.replace(` ${run}`, ''), t.status, t.vertical, t.ownerEmail?.replace(run, 'RUN') ?? null, t.plan && [t.plan.code.replace(run, 'RUN'), t.plan.version, t.plan.outdated]]),
    [
      ['Delta', 'active', null, null, null],
      ['Gamma 50% off', 'suspended', 'barberia', null, ['pro-RUN', 1, true]],
      ['Beta Clinic', 'trial', 'consultorio', 'bob-RUN@example.test', ['basic-RUN', 1, false]],
      ['Alpha Barber', 'active', 'barberia', 'ana-RUN@example.test', ['pro-RUN', 1, true]],
    ],
  )
  assert.equal(page.total, 4)
  assert.ok(page.verticals.includes('barberia') && page.verticals.includes('consultorio'))
})

test('status filter: suspension wins; no plan reads as active', async () => {
  assert.deepEqual(await names({ status: 'suspended' }), ['Gamma 50% off'])
  assert.deepEqual(await names({ status: 'trial' }), ['Beta Clinic'])
  assert.deepEqual(await names({ status: 'active' }), ['Delta', 'Alpha Barber'])
  assert.deepEqual(await names({ status: 'past_due' }), [])
})

test('plan and vertical filters; `none` is tenants without a plan; an unknown plan id matches nothing', async () => {
  assert.deepEqual(await names({ plan: pro.id }), ['Gamma 50% off', 'Alpha Barber'])
  assert.deepEqual(await names({ plan: basic.id }), ['Beta Clinic'])
  assert.deepEqual(await names({ plan: 'none' }), ['Delta'])
  assert.deepEqual(await names({ plan: 'not-a-uuid' }), [])
  assert.deepEqual(await names({ plan: randomUUID() }), [])
  assert.deepEqual(await names({ vertical: 'barberia' }), ['Gamma 50% off', 'Alpha Barber'])
  assert.deepEqual(await names({ vertical: 'barberia', status: 'active' }), ['Alpha Barber'])
})

test('search by name, slug or any owner email, case-insensitive; not by a non-owner member', async () => {
  assert.deepEqual(await names({ query: `BETA CLINIC ${run}` }), ['Beta Clinic'])
  assert.deepEqual(await names({ query: `alpha-barber-${run}` }), ['Alpha Barber'])
  assert.deepEqual(await names({ query: `carla-${run}` }), ['Beta Clinic'])
  assert.deepEqual(await names({ query: `dan-${run}` }), [])
})

test('LIKE wildcards in the search are literal', async () => {
  assert.deepEqual(await names({ query: `50% off ${run}` }), ['Gamma 50% off'])
  assert.deepEqual((await list({ query: `_${run}` })).items, [])
})

test('pages: size and offset, the total counts every match', async () => {
  const first = await list({ pageSize: 3 })
  const second = await list({ pageSize: 3, page: 2 })
  assert.equal(first.items.length, 3)
  assert.equal(second.items.length, 1)
  assert.equal(first.total, 4)
  assert.equal(second.total, 4)
  assert.equal(new Set([...first.items, ...second.items].map((t) => t.id)).size, 4)
  assert.deepEqual((await list({ pageSize: 3, page: 9 })).items, [])
})
