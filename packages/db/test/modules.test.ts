// Integration test (SA-14): the module catalog, per-business overrides with their audit, and what decides a
// business's modules. Needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`,
// `pnpm --filter @saas/db db:app-role`). Run with `pnpm test:db`.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createDb, makeModuleCatalog, makePlanCatalog } from '../src/index.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const catalog = makeModuleCatalog(app)
const plans = makePlanCatalog(app)
const orgs: string[] = []
const keys: string[] = []
const planIds: string[] = []
const terms = { priceCents: 0, currency: 'USD', maxProfessionals: null, maxLocations: null, maxBookingsPerMonth: null, whatsappCredits: 0, smsCredits: 0 }

async function tenant() {
  const id = `org-${randomUUID()}`
  await owner.query('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $2, $3, now())', [id, 'Test', id])
  orgs.push(id)
  return id
}
const newKey = () => {
  const key = `m-${randomUUID().slice(0, 8)}`
  keys.push(key)
  return key
}

before(async () => {
  await owner.connect()
})

after(async () => {
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  await owner.query('DELETE FROM tenant_module_event WHERE organization_id = ANY($1) OR module_key = ANY($2)', [orgs, keys])
  await owner.query('DELETE FROM tenant_module WHERE organization_id = ANY($1) OR module_key = ANY($2)', [orgs, keys])
  await owner.query('DELETE FROM subscription_event WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM tenant_subscription WHERE organization_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM plan_version WHERE plan_id = ANY($1)', [planIds])
  await owner.query('DELETE FROM plan WHERE id = ANY($1)', [planIds])
  await owner.query('DELETE FROM apikey WHERE reference_id = ANY($1)', [orgs])
  await owner.query('DELETE FROM module WHERE key = ANY($1)', [keys])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [orgs])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
})

test('the catalog: the built-in module is there; create, a taken key, update and an unknown key', async () => {
  assert.ok((await catalog.list()).some((m) => m.key === 'api-access' && m.stage === 'general'))
  const key = newKey()
  assert.deepEqual(await catalog.create({ key, name: 'Lista de espera', description: '', stage: 'beta', actorId: 's' }), { key, name: 'Lista de espera', description: '', stage: 'beta' })
  assert.equal(await catalog.create({ key, name: 'Otra', description: '', stage: 'beta', actorId: 's' }), 'key_taken')
  assert.deepEqual(await catalog.update(key, { name: 'Espera', description: 'd', stage: 'general', actorId: 's2' }), { key, name: 'Espera', description: 'd', stage: 'general' })
  // No description: the stored one stays.
  assert.deepEqual(await catalog.update(key, { name: 'Espera', stage: 'beta', actorId: 's2' }), { key, name: 'Espera', description: 'd', stage: 'beta' })
  assert.equal(await catalog.update('m-nope-nope', { name: 'x', description: '', stage: 'beta', actorId: 's' }), 'not_found')
  await assert.rejects(app.$client.query("INSERT INTO module (key, name, stage, updated_by) VALUES ('m-bad', 'x', 'on', 's')"))
})

test('forTenant: no plan reads as null, a plan gives its modules, an unknown tenant is reported', async () => {
  const t = await tenant()
  const before = await catalog.forTenant(t)
  assert.ok(before !== 'tenant_not_found')
  assert.equal(before.planModules, null)
  assert.equal(before.overrides.size, 0)
  const created = await plans.create({ code: `p-${randomUUID().slice(0, 8)}`, name: 'P', terms: { ...terms, modules: ['api-access'] }, actorId: 's' })
  assert.ok(created !== 'code_taken')
  planIds.push(created.id)
  assert.equal(await plans.assignPlan(t, created.id, { actorId: 's', reason: 'r' }), 'ok')
  const after = await catalog.forTenant(t)
  assert.ok(after !== 'tenant_not_found')
  assert.deepEqual(after.planModules, ['api-access'])
  assert.equal(await catalog.forTenant(`org-${randomUUID()}`), 'tenant_not_found')
})

test('setOverride: on, off, back to the plan; each change audited; the audit is append-only', async () => {
  const t = await tenant()
  const key = newKey()
  await catalog.create({ key, name: 'Fichas', description: '', stage: 'beta', actorId: 's' })
  assert.equal(await catalog.setOverride(t, key, { enabled: true, actorId: 'staff-1', reason: 'piloto' }), 'ok')
  let inputs = await catalog.forTenant(t)
  assert.ok(inputs !== 'tenant_not_found')
  assert.deepEqual({ ...inputs.overrides.get(key), at: undefined }, { enabled: true, actor: 'staff-1', reason: 'piloto', at: undefined })
  assert.equal(await catalog.setOverride(t, key, { enabled: false, actorId: 'staff-1', reason: 'fallo' }), 'ok')
  inputs = await catalog.forTenant(t)
  assert.ok(inputs !== 'tenant_not_found')
  assert.equal(inputs.overrides.get(key)?.enabled, false)
  assert.equal(await catalog.setOverride(t, key, { enabled: null, actorId: 'staff-2', reason: 'fin' }), 'ok')
  inputs = await catalog.forTenant(t)
  assert.ok(inputs !== 'tenant_not_found')
  assert.equal(inputs.overrides.has(key), false)

  // Back to the plan again: nothing to remove, so no audit row.
  assert.equal(await catalog.setOverride(t, key, { enabled: null, actorId: 'staff-2', reason: 'otra vez' }), 'ok')
  const { rows } = await owner.query('SELECT enabled, actor_id, reason FROM tenant_module_event WHERE organization_id = $1 ORDER BY at', [t])
  assert.deepEqual(rows, [
    { enabled: true, actor_id: 'staff-1', reason: 'piloto' },
    { enabled: false, actor_id: 'staff-1', reason: 'fallo' },
    { enabled: null, actor_id: 'staff-2', reason: 'fin' },
  ])
  await assert.rejects(app.$client.query('DELETE FROM tenant_module_event WHERE organization_id = $1', [t]))
  await assert.rejects(app.$client.query("UPDATE tenant_module_event SET reason = 'x' WHERE organization_id = $1", [t]))

  assert.equal(await catalog.setOverride(t, 'm-nope-nope', { enabled: true, actorId: 's', reason: 'r' }), 'module_not_found')
  assert.equal(await catalog.setOverride(`org-${randomUUID()}`, key, { enabled: true, actorId: 's', reason: 'r' }), 'tenant_not_found')
})

test('a key created without a plan keeps api-access when a plan comes later; on a plan without it, no key', async () => {
  const t = await tenant()
  await owner.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'org-keys', $2, $3, now(), now())", [randomUUID(), randomUUID(), t])
  const inputs = await catalog.forTenant(t)
  assert.ok(inputs !== 'tenant_not_found')
  assert.deepEqual([inputs.overrides.get('api-access')?.enabled, inputs.overrides.get('api-access')?.actor], [true, 'system'])
  // A second key changes nothing more.
  await owner.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'org-keys', $2, $3, now(), now())", [randomUUID(), randomUUID(), t])
  const { rows } = await owner.query("SELECT count(*)::int AS n FROM tenant_module_event WHERE organization_id = $1 AND module_key = 'api-access'", [t])
  assert.equal(rows[0].n, 1)
  // Staff remove it; a later key does not record it again.
  await catalog.setOverride(t, 'api-access', { enabled: null, actorId: 'staff-1', reason: 'que siga su plan' })
  await owner.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'org-keys', $2, $3, now(), now())", [randomUUID(), randomUUID(), t])
  const removed = await catalog.forTenant(t)
  assert.ok(removed !== 'tenant_not_found')
  assert.equal(removed.overrides.has('api-access'), false)

  // Two first keys at once: both are created, one override and one audit row.
  const pair = await tenant()
  const pool = new pg.Pool({ connectionString: APP_URL, max: 2 })
  const insertKey = () => pool.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'org-keys', $2, $3, now(), now())", [randomUUID(), randomUUID(), pair])
  await Promise.all([insertKey(), insertKey()])
  await pool.end()
  const pairEvents = await owner.query("SELECT count(*)::int AS n FROM tenant_module_event WHERE organization_id = $1 AND module_key = 'api-access'", [pair])
  assert.equal(pairEvents.rows[0].n, 1)

  const onPlan = await tenant()
  const created = await plans.create({ code: `p-${randomUUID().slice(0, 8)}`, name: 'P', terms: { ...terms, modules: [] }, actorId: 's' })
  assert.ok(created !== 'code_taken')
  planIds.push(created.id)
  await plans.assignPlan(onPlan, created.id, { actorId: 's', reason: 'r' })
  // Postgres refuses the key itself, so no path (Better Auth's own routes included) skips the module.
  await assert.rejects(
    owner.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'org-keys', $2, $3, now(), now())", [randomUUID(), randomUUID(), onPlan]),
    (e: unknown) => (e as { code?: string }).code === '23514' && (e as { constraint?: string }).constraint === 'module_disabled',
  )
  const planned = await catalog.forTenant(onPlan)
  assert.ok(planned !== 'tenant_not_found')
  assert.equal(planned.overrides.has('api-access'), false)
})

test('a key is refused while api-access is a beta without access, even for a business without a plan', async () => {
  const t = await tenant()
  await owner.query("UPDATE module SET stage = 'beta' WHERE key = 'api-access'")
  try {
    await assert.rejects(
      owner.query("INSERT INTO apikey (id, config_id, key, reference_id, created_at, updated_at) VALUES ($1, 'org-keys', $2, $3, now(), now())", [randomUUID(), randomUUID(), t]),
      (e: unknown) => (e as { constraint?: string }).constraint === 'module_disabled',
    )
    const inputs = await catalog.forTenant(t)
    assert.ok(inputs !== 'tenant_not_found')
    assert.equal(inputs.overrides.has('api-access'), false)
  } finally {
    await owner.query("UPDATE module SET stage = 'general' WHERE key = 'api-access'")
  }
})

test('tenant_module_enabled in Postgres follows the same order as resolveModule in core', async () => {
  const enabled = async (t: string, key: string) => (await owner.query('SELECT tenant_module_enabled($1, $2) AS on', [t, key])).rows[0].on as boolean
  const general = newKey()
  const beta = newKey()
  const disabled = newKey()
  await catalog.create({ key: general, name: 'G', description: '', stage: 'general', actorId: 's' })
  await catalog.create({ key: beta, name: 'B', description: '', stage: 'beta', actorId: 's' })
  await catalog.create({ key: disabled, name: 'D', description: '', stage: 'disabled', actorId: 's' })
  const noPlan = await tenant()
  // No plan: every general module, no beta, nothing disabled, nothing unknown.
  assert.deepEqual([await enabled(noPlan, general), await enabled(noPlan, beta), await enabled(noPlan, disabled), await enabled(noPlan, 'm-nope-nope')], [true, false, false, false])
  const created = await plans.create({ code: `p-${randomUUID().slice(0, 8)}`, name: 'P', terms: { ...terms, modules: [beta] }, actorId: 's' })
  assert.ok(created !== 'code_taken')
  planIds.push(created.id)
  const onPlan = await tenant()
  await plans.assignPlan(onPlan, created.id, { actorId: 's', reason: 'r' })
  // A plan: a general module only when listed; a listed beta stays off without access.
  assert.deepEqual([await enabled(onPlan, general), await enabled(onPlan, beta)], [false, false])
  // Overrides win over the plan and the beta, never over disabled.
  await catalog.setOverride(onPlan, general, { enabled: true, actorId: 's', reason: 'r' })
  await catalog.setOverride(onPlan, beta, { enabled: true, actorId: 's', reason: 'r' })
  await catalog.setOverride(onPlan, disabled, { enabled: true, actorId: 's', reason: 'r' })
  await catalog.setOverride(noPlan, general, { enabled: false, actorId: 's', reason: 'r' })
  assert.deepEqual([await enabled(onPlan, general), await enabled(onPlan, beta), await enabled(onPlan, disabled), await enabled(noPlan, general)], [true, true, false, false])
})
