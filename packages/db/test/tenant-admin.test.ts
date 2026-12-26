// Integration test (SA-01): the tenant list for platform staff. Needs the local Postgres (`docker compose up -d`,
// `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makePlanCatalog, makeTenantAdmin, type TenantListFilterRow } from '../src/index.ts'
import { cleanupTenants, seedAgenda } from './fixtures.ts'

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
  await owner.query("UPDATE tenant_subscription SET status = 'trial', trial_ends_at = now() + interval '7 days' WHERE organization_id = $1", [beta])
  // Pro gets a new version: Alpha and Gamma stay on version 1, now outdated.
  await catalog.publishVersion(p.id, { name: 'Pro', terms: { ...terms, priceCents: 100 }, actorId: 's' })
})

after(async () => {
  await cleanupTenants(owner, orgs)
  await owner.query('DELETE FROM session WHERE user_id = ANY($1)', [users])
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

test('detail: usage against the plan limits, staff, last access and plan history', async () => {
  const staffId = await addUser(`staff-${run}@example.test`)
  const t = await org('Epsilon', { owners: [`eve-${run}@example.test`], members: [`fred-${run}@example.test`] })
  const limited = await catalog.create({ code: `lim-${run}`, name: 'Limited', terms: { ...terms, maxProfessionals: 3, maxBookingsPerMonth: 10 }, actorId: staffId })
  if (limited === 'code_taken') throw new Error('plan code collides')
  plans.push(limited.id)
  await catalog.assignPlan(t, basic.id, { actorId: 'system:test', reason: 'trial start' })
  await catalog.assignPlan(t, limited.id, { actorId: staffId, reason: 'upgrade' })
  const agenda = await seedAgenda(app, t)
  await seedAgenda(app, t)
  // Someone who left the agenda (NA-13) takes no place.
  await owner.query("INSERT INTO professional (tenant_id, location_id, name) VALUES ($1, $2, 'Left')", [t, agenda.locationId])
  await owner.query("UPDATE professional SET archived_at = now() WHERE tenant_id = $1 AND name = 'Left'", [t])
  const at = new Date(Date.UTC(2027, 0, 4, 15))
  await owner.query(
    `INSERT INTO appointment (tenant_id, location_id, professional_id, service_id, status, starts_at, ends_at, occupied_from, occupied_to, created_by, created_at)
     VALUES ($1, $2, $3, $4, 'cancelled', $5, $6, $5, $6, 'test', now()), ($1, $2, $3, $4, 'confirmed', $5, $6, $5, $6, 'test', now() - interval '70 days')`,
    [t, agenda.locationId, agenda.professionalId, agenda.serviceId, at, new Date(at.getTime() + 1_800_000)],
  )
  const ownerId = (await owner.query('SELECT user_id FROM member WHERE organization_id = $1 ORDER BY created_at LIMIT 1', [t])).rows[0].user_id
  const addSession = (userId: string, updatedAgo: string, activeOrg: string | null, impersonatedBy: string | null = null) =>
    owner.query(
      `INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id, active_organization_id, impersonated_by)
       VALUES ($1, (now() at time zone 'utc') + interval '1 day', $2, (now() at time zone 'utc') - interval '2 days', (now() at time zone 'utc') - $3::interval, $4, $5, $6)`,
      [`s-${randomUUID()}`, randomUUID(), updatedAgo, userId, activeOrg, impersonatedBy],
    )
  // The owner an hour ago, with another tenant active: still this tenant's team.
  await addSession(ownerId, '1 hour', `org-${randomUUID()}`)
  // Staff impersonating the owner a minute ago, and a non-member: neither counts.
  await addSession(ownerId, '1 minute', t, staffId)
  await addSession(staffId, '30 seconds', t)

  const detail = await admin.detail(t)
  assert.notEqual(detail, 'not_found')
  if (detail === 'not_found') return
  assert.equal(detail.id, t)
  assert.equal(detail.plan?.code, `lim-${run}`)
  // Two of each seeded; this month's appointments count, cancelled included, last quarter's do not.
  assert.deepEqual(detail.usage.professionals, { used: 2, limit: 3 })
  assert.deepEqual(detail.usage.locations, { used: 2, limit: null })
  assert.deepEqual(detail.usage.bookingsThisMonth, { used: 1, limit: 10 })
  assert.ok(detail.usage.monthStart.getTime() <= Date.now())
  assert.equal(detail.usage.timeZone, 'America/Guayaquil')
  assert.deepEqual(
    detail.staff.map((m) => [m.email.replace(run, 'RUN'), m.role]),
    [
      ['eve-RUN@example.test', 'owner'],
      ['fred-RUN@example.test', 'admin'],
    ],
  )
  assert.ok(detail.lastAccessAt && Math.abs(detail.lastAccessAt.getTime() - (Date.now() - 3_600_000)) < 120_000)
  assert.deepEqual(
    detail.subscriptionHistory.map((h) => [h.kind, h.from && h.from.planCode.replace(run, 'RUN'), h.to.planCode.replace(run, 'RUN'), h.actor.replace(run, 'RUN'), h.reason]),
    [
      ['assigned', 'basic-RUN', 'lim-RUN', 'staff-RUN@example.test', 'upgrade'],
      ['assigned', null, 'basic-RUN', 'system:test', 'trial start'],
    ],
  )
})

test('detail: a tenant without plan, location or session reads as unlimited, UTC month, no access', async () => {
  const t = await org('Zeta')
  const detail = await admin.detail(t)
  if (detail === 'not_found') throw new Error('expected the tenant')
  assert.deepEqual(detail.usage.bookingsThisMonth, { used: 0, limit: null })
  assert.equal(detail.usage.monthStart.getUTCDate(), 1)
  assert.equal(detail.usage.monthStart.getUTCHours(), 0)
  assert.equal(detail.usage.timeZone, 'UTC')
  assert.equal(detail.lastAccessAt, null)
  assert.deepEqual(detail.subscriptionHistory, [])
})

test('detail: a location with an unknown time zone reads as UTC instead of failing', async () => {
  const t = await org('Eta')
  await seedAgenda(app, t, { timeZone: 'Foo/Bar' })
  const detail = await admin.detail(t)
  if (detail === 'not_found') throw new Error('expected the tenant')
  assert.equal(detail.usage.timeZone, 'UTC')
  // Postgres resolves names in any case, like the plan limit trigger: kept as stored.
  const lower = await org('Iota')
  await seedAgenda(app, lower, { timeZone: 'america/guayaquil' })
  const lowered = await admin.detail(lower)
  if (lowered === 'not_found') throw new Error('expected the tenant')
  assert.equal(lowered.usage.timeZone, 'america/guayaquil')
  assert.equal(lowered.usage.monthStart.getUTCHours(), 5)
  // A name Postgres knows is kept, whatever its shape.
  const u = await org('Theta')
  await seedAgenda(app, u, { timeZone: 'Etc/GMT+5' })
  const known = await admin.detail(u)
  if (known === 'not_found') throw new Error('expected the tenant')
  assert.equal(known.usage.timeZone, 'Etc/GMT+5')
})

test('detail: an unknown tenant is not_found', async () => {
  assert.equal(await admin.detail(`org-${randomUUID()}`), 'not_found')
})
