// Integration test (SA-05): a business created by staff from a template and a plan, with its owner. Needs the local
// Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeBusinessProvisioning, makePlanCatalog, revokePasswordResetTokens, type PlanTermsRow } from '../src/index.ts'
import { cleanupTenants } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const businesses = makeBusinessProvisioning(app)
const catalog = makePlanCatalog(app)
const run = randomUUID().slice(0, 8)
const tenants: string[] = []
const planIds: string[] = []
const terms: PlanTermsRow = { priceCents: 1900, currency: 'USD', maxProfessionals: 1, maxLocations: 1, maxBookingsPerMonth: 10, whatsappCredits: 0, smsCredits: 0, modules: [] }
let planId = ''

const input = (over: Record<string, unknown> = {}) => ({
  name: `Barbería ${run}`,
  slug: `biz-${run}`,
  ownerEmail: `ana-${run}@example.test`,
  ownerName: 'Ana',
  templateKey: 'barberia',
  planId,
  trial: false,
  reason: 'Vendido',
  actorId: 'staff-1',
  trialEndsAt: null as Date | null,
  ...over,
})
const created = (r: Awaited<ReturnType<typeof businesses.create>>) => {
  if (typeof r === 'string') throw new Error(r)
  tenants.push(r.tenantId)
  return r
}

before(async () => {
  await owner.connect()
  const plan = await catalog.create({ code: `biz-${run}`, name: 'Biz', terms, actorId: 's' })
  if (plan === 'code_taken') throw new Error('code taken')
  planIds.push(plan.id)
  planId = plan.id
})

after(async () => {
  await cleanupTenants(owner, tenants)
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  for (const table of ['subscription_event', 'tenant_subscription', 'tenant_account', 'member']) await owner.query(`DELETE FROM ${table} WHERE organization_id = ANY($1)`, [tenants])
  await owner.query('DELETE FROM service WHERE tenant_id = ANY($1)', [tenants])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [tenants])
  await owner.query('DELETE FROM "user" WHERE email LIKE $1', [`%-${run}@example.test`])
  await owner.query('DELETE FROM plan_version WHERE plan_id = ANY($1)', [planIds])
  await owner.query('DELETE FROM plan WHERE id = ANY($1)', [planIds])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('a business: its owner (a new verified account), type, template version, plan with history, and sample services', async () => {
  const r = created(await businesses.create(input()))
  assert.deepEqual([r.owner.email, r.owner.name, r.owner.hasPassword], [`ana-${run}@example.test`, 'Ana', false])
  const q = async (text: string) => (await owner.query(text, [r.tenantId])).rows
  assert.deepEqual(await q('SELECT o.slug, m.role, u.email_verified FROM organization o JOIN member m ON m.organization_id = o.id JOIN "user" u ON u.id = m.user_id WHERE o.id = $1'), [
    { slug: `biz-${run}`, role: 'owner', email_verified: true },
  ])
  const [acct] = await q("SELECT a.vertical, a.template_version_id = t.current_version_id AS current, a.trial_started_at FROM tenant_account a JOIN vertical_template t ON t.key = 'barberia' WHERE a.organization_id = $1")
  assert.deepEqual(acct, { vertical: 'barberia', current: true, trial_started_at: null })
  assert.deepEqual(await q('SELECT status, trial_ends_at FROM tenant_subscription WHERE organization_id = $1'), [{ status: 'active', trial_ends_at: null }])
  assert.deepEqual(await q('SELECT actor_id, reason, from_plan_version_id FROM subscription_event WHERE organization_id = $1'), [{ actor_id: 'staff-1', reason: 'Alta asistida: Vendido', from_plan_version_id: null }])
  const [{ content }] = (await owner.query("SELECT v.content FROM vertical_template t JOIN vertical_template_version v ON v.id = t.current_version_id WHERE t.key = 'barberia'")).rows
  const services = await q('SELECT name, duration_min FROM service WHERE tenant_id = $1 ORDER BY name')
  assert.deepEqual(services, content.services.map((s: { name: string; durationMin: number }) => ({ name: s.name, duration_min: s.durationMin })).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)))
  assert.ok(services.length > 0)
  assert.deepEqual(await q('SELECT terminology, fields, policies FROM business_profile WHERE tenant_id = $1'), [{ terminology: content.terminology, fields: content.fields, policies: content.policies }])
})

test('a taken slug, an unknown plan or template: nothing is created', async () => {
  // Only this run's users: other test files add theirs at the same time.
  const users = async () => (await owner.query('SELECT count(*)::int AS n FROM "user" WHERE email LIKE $1', [`%-${run}@example.test`])).rows[0].n
  const before = await users()
  assert.equal(await businesses.create(input({ ownerEmail: `other-${run}@example.test` })), 'slug_taken')
  assert.equal(await businesses.create(input({ slug: `biz2-${run}`, planId: randomUUID() })), 'plan_not_found')
  assert.equal(await businesses.create(input({ slug: `biz2-${run}`, planId: 'nope' })), 'plan_not_found')
  assert.equal(await businesses.create(input({ slug: `biz2-${run}`, templateKey: 'nope' })), 'template_not_found')
  assert.equal(await users(), before)
})

test('an existing account, matched without case, becomes the owner; its password is seen; a trial starts', async () => {
  const userId = `u-${randomUUID()}`
  await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, true, now(), now())', [userId, 'Bea', `Bea-${run}@example.test`])
  await owner.query("INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES ($1, $2, 'credential', $2, 'hash', now(), now())", [`a-${randomUUID()}`, userId])
  const endsAt = new Date(Date.now() + 14 * 86_400_000)
  const r = created(await businesses.create(input({ slug: `biz3-${run}`, ownerEmail: `bea-${run}@example.test`, trial: true, trialEndsAt: endsAt })))
  assert.deepEqual([r.owner.userId, r.owner.name, r.owner.hasPassword], [userId, 'Bea', true])
  const [sub] = (await owner.query('SELECT status, trial_ends_at FROM tenant_subscription WHERE organization_id = $1', [r.tenantId])).rows
  assert.deepEqual([sub.status, sub.trial_ends_at.getTime()], ['trial', endsAt.getTime()])
  assert.ok((await owner.query('SELECT trial_started_at FROM tenant_account WHERE organization_id = $1', [r.tenantId])).rows[0].trial_started_at)
  assert.deepEqual(await businesses.firstOwner(r.tenantId), { owner: r.owner, businessName: `Barbería ${run}` })
  assert.equal(await businesses.firstOwner(`org-${randomUUID()}`), 'tenant_not_found')
})

test('an existing account nobody verified is not made owner: nothing is created, the account is untouched', async () => {
  const userId = `u-${randomUUID()}`
  await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, false, now(), now())', [userId, 'Eve', `eve-${run}@example.test`])
  await owner.query("INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES ($1, $2, 'credential', $2, 'hash', now(), now())", [`a-${randomUUID()}`, userId])
  assert.equal(await businesses.create(input({ slug: `biz4-${run}`, ownerEmail: `eve-${run}@example.test` })), 'owner_unverified')
  assert.deepEqual((await owner.query('SELECT count(*)::int AS n FROM organization WHERE slug = $1', [`biz4-${run}`])).rows, [{ n: 0 }])
  assert.deepEqual((await owner.query('SELECT email_verified, (SELECT count(*)::int FROM account WHERE user_id = $1) AS accounts FROM "user" WHERE id = $1', [userId])).rows, [{ email_verified: false, accounts: 1 }])
})

test("revoking a user's password links deletes only their reset links", async () => {
  const [a, b] = [`u-${randomUUID()}`, `u-${randomUUID()}`]
  const add = (identifier: string, value: string) =>
    owner.query("INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES ($1, $2, $3, now() + interval '1 day', now(), now())", [randomUUID(), identifier, value])
  await add(`reset-password:${run}-1`, a)
  await add(`reset-password:${run}-2`, a)
  await add(`reset-password:${run}-3`, b)
  await add(`other:${run}`, a)
  await revokePasswordResetTokens(app, a)
  const { rows } = await owner.query('SELECT identifier FROM verification WHERE identifier LIKE $1 ORDER BY identifier', [`%${run}%`])
  assert.deepEqual(rows.map((r) => r.identifier), [`other:${run}`, `reset-password:${run}-3`])
  await owner.query('DELETE FROM verification WHERE identifier LIKE $1', [`%${run}%`])
})
