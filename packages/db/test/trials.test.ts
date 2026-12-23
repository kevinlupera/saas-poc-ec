// Integration test (SA-08): the free plan, trials, and how each trial ends. Needs the local Postgres (`docker compose
// up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makePlanCatalog, makeTrialStore, TRIAL_JOB_ACTOR, type PlanTermsRow, type TrialPolicyRow } from '../src/index.ts'
import { cleanupTenants } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const store = makeTrialStore(app)
const catalog = makePlanCatalog(app)
const run = randomUUID().slice(0, 8)
const tenants: string[] = []
const planIds: string[] = []
const DAY = 86_400_000
let seeded: TrialPolicyRow

const terms = (priceCents: number): PlanTermsRow => ({ priceCents, currency: 'USD', maxProfessionals: 1, maxLocations: 1, maxBookingsPerMonth: 10, whatsappCredits: 0, smsCredits: 0, modules: [] })

async function newPlan(code: string, priceCents: number) {
  const created = await catalog.create({ code: `${code}-${run}`, name: `${code}-${run}`, terms: terms(priceCents), actorId: 'staff-1' })
  if (created === 'code_taken') throw new Error('code taken')
  planIds.push(created.id)
  return created
}

async function tenant(ownerEmail?: string) {
  const id = `org-${randomUUID()}`
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $2, $3, now())', [id, `Negocio ${run}`, id])
  tenants.push(id)
  if (ownerEmail) {
    const userId = `user-${randomUUID()}`
    await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, true, now(), now())', [userId, 'Ana', ownerEmail])
    await owner.query("INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'owner', now())", [`m-${randomUUID()}`, id, userId])
  }
  return id
}

const subscription = async (id: string) =>
  (await owner.query('SELECT plan_version_id, status, trial_ends_at, pre_trial_plan_version_id FROM tenant_subscription WHERE organization_id = $1', [id])).rows[0]
const events = async (id: string) => (await owner.query('SELECT actor_id, reason FROM subscription_event WHERE organization_id = $1 ORDER BY at, id', [id])).rows

before(async () => {
  await owner.connect()
  seeded = await store.getPolicy()
})

after(async () => {
  // Put the seeded policy back before the test plans go.
  await store.setPolicy({ days: seeded.days, onExpiry: seeded.onExpiry, freePlanId: seeded.freePlanId, actorId: 'migration' })
  await cleanupTenants(owner, tenants)
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  for (const table of ['subscription_event', 'tenant_status_event', 'tenant_subscription', 'tenant_account', 'member']) {
    await owner.query(`DELETE FROM ${table} WHERE organization_id = ANY($1)`, [tenants])
  }
  await owner.query("DELETE FROM \"user\" WHERE email LIKE $1", [`%-${run}@example.test`])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [tenants])
  await owner.query('DELETE FROM plan_version WHERE plan_id = ANY($1)', [planIds])
  await owner.query('DELETE FROM plan WHERE id = ANY($1)', [planIds])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('the migration seeds a free plan at price 0 and a 14-day policy that ends on it', async () => {
  const { rows } = await owner.query("SELECT v.price_cents FROM plan p JOIN plan_version v ON v.id = p.current_version_id WHERE p.code = 'gratis'")
  assert.equal(rows[0]?.price_cents, 0)
  assert.equal(seeded.days, 14)
  assert.equal(seeded.onExpiry, 'free')
  assert.equal(seeded.freePlanName, 'Gratis')
  assert.equal(seeded.freePlanIsFree, true)
})

test('the policy only takes a plan that costs 0 now, and Postgres keeps it to one valid row', async () => {
  const paid = await newPlan('paid', 1900)
  const free = await newPlan('free', 0)
  assert.equal(await store.setPolicy({ days: 30, onExpiry: 'free', freePlanId: paid.id, actorId: 'staff-1' }), 'plan_not_free')
  assert.equal(await store.setPolicy({ days: 30, onExpiry: 'free', freePlanId: randomUUID(), actorId: 'staff-1' }), 'plan_not_found')
  assert.equal(await store.setPolicy({ days: 30, onExpiry: 'free', freePlanId: 'not-a-uuid', actorId: 'staff-1' }), 'plan_not_found')
  assert.equal(await store.setPolicy({ days: 30, onExpiry: 'free', freePlanId: free.id, actorId: 'staff-1' }), 'ok')
  assert.deepEqual([(await store.getPolicy()).days, (await store.getPolicy()).freePlanName], [30, free.name])
  await assert.rejects(owner.query("INSERT INTO trial_policy (id, days, on_expiry, updated_by) VALUES (false, 7, 'block', 'x')"))
  await assert.rejects(owner.query('UPDATE trial_policy SET free_plan_id = NULL'))
  await assert.rejects(owner.query('UPDATE trial_policy SET days = 0'))
})

test('one trial per business, with its end and a history row; a plan assignment ends it', async () => {
  const pro = await newPlan('pro', 4900)
  const t = await tenant()
  const endsAt = new Date(Date.now() + 14 * DAY)
  assert.equal(await store.startTrial(t, { planId: pro.id, endsAt, actorId: 'staff-1', reason: 'Demo' }), 'ok')
  const sub = await subscription(t)
  assert.deepEqual([sub.plan_version_id, sub.status, sub.trial_ends_at.getTime(), sub.pre_trial_plan_version_id], [pro.current.id, 'trial', endsAt.getTime(), null])
  assert.match((await events(t))[0].reason, /^Prueba hasta .*: Demo$/)
  assert.equal(await store.startTrial(t, { planId: pro.id, endsAt, actorId: 'staff-1', reason: 'Otra' }), 'trial_already_used')
  assert.equal(await store.startTrial(`org-${randomUUID()}`, { planId: pro.id, endsAt, actorId: 'staff-1', reason: 'r' }), 'tenant_not_found')
  assert.equal(await store.startTrial(t, { planId: randomUUID(), endsAt, actorId: 'staff-1', reason: 'r' }), 'plan_not_found')
  // Staff put it on the same plan for real: the trial ends and the change is recorded.
  assert.equal(await catalog.assignPlan(t, pro.id, { actorId: 'staff-1', reason: 'Pagó' }), 'ok')
  assert.deepEqual([(await subscription(t)).status, (await subscription(t)).trial_ends_at], ['active', null])
  assert.equal((await events(t)).length, 2)
  assert.equal((await subscription(t)).pre_trial_plan_version_id, null)
  // A trial end without status trial, or the other way round, never reaches the table.
  await assert.rejects(owner.query("UPDATE tenant_subscription SET status = 'trial' WHERE organization_id = $1", [t]))
  await assert.rejects(owner.query('UPDATE tenant_subscription SET trial_ends_at = now() WHERE organization_id = $1', [t]))
})

test('a trial would replace a paid plan, or start on a suspended business: refused; a free plan is kept to go back to', async () => {
  const paid = await newPlan('paid3', 1900)
  const free = await newPlan('free3', 0)
  const pro = await newPlan('pro3', 4900)
  const endsAt = new Date(Date.now() + 14 * DAY)
  const paying = await tenant()
  await catalog.assignPlan(paying, paid.id, { actorId: 's', reason: 'r' })
  assert.equal(await store.startTrial(paying, { planId: pro.id, endsAt, actorId: 's', reason: 'r' }), 'paid_plan')
  assert.equal((await subscription(paying)).status, 'active')
  const suspended = await tenant()
  await owner.query('INSERT INTO tenant_account (organization_id, suspended_at) VALUES ($1, now())', [suspended])
  assert.equal(await store.startTrial(suspended, { planId: pro.id, endsAt, actorId: 's', reason: 'r' }), 'tenant_suspended')
  assert.equal(await subscription(suspended), undefined)
  const onFree = await tenant()
  await catalog.assignPlan(onFree, free.id, { actorId: 's', reason: 'r' })
  assert.equal(await store.startTrial(onFree, { planId: pro.id, endsAt, actorId: 's', reason: 'r' }), 'ok')
  assert.equal((await subscription(onFree)).pre_trial_plan_version_id, free.current.id)
})

test('ending and expired trials, with the owner email; each expiry as the policy says, once', async () => {
  const pro = await newPlan('pro2', 4900)
  const free = await newPlan('free2', 0)
  const now = new Date()
  const soon = await tenant(`soon-${run}@example.test`)
  const gone = await tenant(`gone-${run}@example.test`)
  const blocked = await tenant()
  const changed = await tenant()
  await store.startTrial(soon, { planId: pro.id, endsAt: new Date(now.getTime() + 2 * DAY), actorId: 's', reason: 'r' })
  for (const t of [gone, blocked, changed]) await store.startTrial(t, { planId: pro.id, endsAt: new Date(now.getTime() + DAY), actorId: 's', reason: 'r' })
  // Time passes for three of them.
  await owner.query("UPDATE tenant_subscription SET trial_ends_at = now() - interval '1 hour' WHERE organization_id = ANY($1)", [[gone, blocked, changed]])

  const ending = (await store.endingTrials(now, new Date(now.getTime() + 7 * DAY))).filter((e) => tenants.includes(e.tenantId))
  assert.deepEqual(ending.map((e) => [e.tenantId, e.ownerEmail, e.businessName, e.timeZone, e.preTrialPlanName]), [[soon, `soon-${run}@example.test`, `Negocio ${run}`, null, null]])
  const expired = (await store.expiredTrials(new Date())).filter((e) => tenants.includes(e.tenantId))
  assert.deepEqual(new Set(expired.map((e) => e.tenantId)), new Set([gone, blocked, changed]))
  const endsOf = (id: string) => expired.find((e) => e.tenantId === id)!.endsAt

  assert.equal(await store.expire(gone, endsOf(gone), { onExpiry: 'free', freePlanId: free.id }), 'moved')
  assert.deepEqual(Object.values(await subscription(gone)), [free.current.id, 'active', null, null])
  assert.deepEqual((await events(gone)).at(-1), { actor_id: TRIAL_JOB_ACTOR, reason: 'Fin de la prueba: pasa al plan gratis' })
  // Run again (two jobs at once, or a retry): nothing more happens.
  assert.equal(await store.expire(gone, endsOf(gone), { onExpiry: 'free', freePlanId: free.id }), 'skipped')
  assert.equal((await events(gone)).length, 2)

  // Read-only: it leaves the trial's paid plan (it had none before), so a reactivation does not hand it Pro.
  assert.equal(await store.expire(blocked, endsOf(blocked), { onExpiry: 'block', freePlanId: free.id }), 'blocked')
  assert.deepEqual(Object.values(await subscription(blocked)), [free.current.id, 'active', null, null])
  assert.ok((await owner.query('SELECT suspended_at FROM tenant_account WHERE organization_id = $1', [blocked])).rows[0]?.suspended_at)
  assert.deepEqual((await owner.query('SELECT actor_id, kind FROM tenant_status_event WHERE organization_id = $1', [blocked])).rows, [{ actor_id: TRIAL_JOB_ACTOR, kind: 'suspended' }])

  // Staff moved it to a plan after the list was read: the job leaves it alone.
  await catalog.assignPlan(changed, pro.id, { actorId: 'staff-1', reason: 'Pagó' })
  assert.equal(await store.expire(changed, endsOf(changed), { onExpiry: 'free', freePlanId: free.id }), 'skipped')
  assert.equal((await subscription(changed)).plan_version_id, pro.current.id)
})

test('a trial ends on a version that costs 0: its own free plan if it had one, else the free plan, never a paid one', async () => {
  const pro = await newPlan('pro4', 4900)
  const free = await newPlan('free4', 0)
  const own = await newPlan('own4', 0)
  const expireNow = async (t: string, action: { onExpiry: 'free' | 'block'; freePlanId: string }) => {
    await owner.query("UPDATE tenant_subscription SET trial_ends_at = date_trunc('milliseconds', now() - interval '1 hour') WHERE organization_id = $1", [t])
    const [expired] = (await store.expiredTrials(new Date())).filter((e) => e.tenantId === t)
    return store.expire(t, expired!.endsAt, action)
  }
  const suspended = async (t: string) => Boolean((await owner.query('SELECT suspended_at FROM tenant_account WHERE organization_id = $1', [t])).rows[0]?.suspended_at)
  const withOwn = await tenant()
  const without = await tenant()
  const blocked = await tenant()
  await catalog.assignPlan(withOwn, own.id, { actorId: 's', reason: 'r' })
  await catalog.assignPlan(blocked, own.id, { actorId: 's', reason: 'r' })
  for (const t of [withOwn, without, blocked]) await store.startTrial(t, { planId: pro.id, endsAt: new Date(Date.now() + 2 * DAY), actorId: 's', reason: 'r' })
  const ending = (await store.endingTrials(new Date(), new Date(Date.now() + 7 * DAY))).filter((e) => e.tenantId === withOwn || e.tenantId === without)
  assert.deepEqual(new Set(ending.map((e) => e.preTrialPlanName)), new Set([own.name, null]))
  // Staff publish a paid version of the free plan after the policy was set.
  await catalog.publishVersion(free.id, { name: free.name, terms: terms(900), actorId: 's' })
  assert.equal(await store.setPolicy({ days: 14, onExpiry: 'block', freePlanId: free.id, actorId: 's' }), 'plan_not_free')
  await owner.query('UPDATE trial_policy SET free_plan_id = $1', [free.id])
  assert.equal((await store.getPolicy()).freePlanIsFree, false)

  assert.equal(await expireNow(withOwn, { onExpiry: 'free', freePlanId: free.id }), 'moved')
  assert.deepEqual(Object.values(await subscription(withOwn)), [own.current.id, 'active', null, null])
  assert.deepEqual((await events(withOwn)).at(-1), { actor_id: TRIAL_JOB_ACTOR, reason: 'Fin de la prueba: vuelve a su plan anterior' })
  assert.equal(await suspended(withOwn), false)

  // No plan of its own: the free plan's latest version that cost 0 (v1), not its paid current one; never no plan.
  assert.equal(await expireNow(without, { onExpiry: 'free', freePlanId: free.id }), 'moved')
  assert.deepEqual(Object.values(await subscription(without)), [free.current.id, 'active', null, null])
  assert.equal(await suspended(without), false)

  assert.equal(await expireNow(blocked, { onExpiry: 'block', freePlanId: free.id }), 'blocked')
  assert.deepEqual(Object.values(await subscription(blocked)), [own.current.id, 'active', null, null])
  assert.deepEqual((await events(blocked)).at(-1), { actor_id: TRIAL_JOB_ACTOR, reason: 'Fin de la prueba sin plan pagado: vuelve a su plan anterior' })
  assert.equal(await suspended(blocked), true)
})

test('a business whose own free plan was migrated meanwhile goes back to the current version', async () => {
  const pro = await newPlan('pro5', 4900)
  const own = await newPlan('own5', 0)
  const t = await tenant()
  await catalog.assignPlan(t, own.id, { actorId: 's', reason: 'r' })
  await store.startTrial(t, { planId: pro.id, endsAt: new Date(Date.now() + DAY), actorId: 's', reason: 'r' })
  const v2 = await catalog.publishVersion(own.id, { name: own.name, terms: { ...terms(0), maxProfessionals: 3 }, actorId: 's' })
  if (v2 === 'not_found') throw new Error('unreachable')
  await owner.query("UPDATE tenant_subscription SET trial_ends_at = date_trunc('milliseconds', now() - interval '1 hour') WHERE organization_id = $1", [t])
  const [expired] = (await store.expiredTrials(new Date())).filter((e) => e.tenantId === t)
  assert.equal(await store.expire(t, expired!.endsAt, { onExpiry: 'free', freePlanId: own.id }), 'moved')
  assert.equal((await subscription(t)).plan_version_id, v2.current.id)
})
