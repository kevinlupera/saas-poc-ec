// Integration test (NA-01): an owner registers a business from a template and changes its type before the first booking.
// Needs the local Postgres (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import pg from 'pg'
import { createDb, makeBusinessOnboarding, makeServiceRepository, makeTemplateCatalog, schema, withTenant } from '../src/index.ts'
import { cleanupTenants, seedAgenda } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

interface Content {
  terminology: { professional: { singular: string } }
  services: { name: string; durationMin: number; priceCents: number | null }[]
  fields: { key: string }[]
  policies: { slotIntervalMin: number }
}

const owner = new pg.Client({ connectionString: OWNER_URL })
const app = createDb(APP_URL)
const app2 = createDb(APP_URL)
const onboarding = makeBusinessOnboarding<Content>(app)
const run = randomUUID().slice(0, 8)
const tenants: string[] = []
const templateIds: string[] = []
let n = 0

const addSession = async (userId: string, active: string | null) => {
  const id = randomUUID()
  await owner.query("INSERT INTO session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at) VALUES ($1, $1, $2, $3, now() + interval '1 day', now(), now())", [id, userId, active])
  return id
}
const activeOf = async (sessionId: string) => (await owner.query('SELECT active_organization_id AS a FROM session WHERE id = $1', [sessionId])).rows[0].a
const newUser = async () => {
  const id = `u-${run}-${++n}`
  await owner.query('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $1, $2, true, now(), now())', [id, `${id}@example.test`])
  return id
}
const register = async (over: Partial<Parameters<typeof onboarding.register>[0]> = {}) => {
  const r = await onboarding.register({ name: 'Mi negocio', slug: `own-${run}-${++n}`, templateKey: 'barberia', userId: over.userId ?? (await newUser()), ...over })
  if (typeof r === 'string') throw new Error(r)
  tenants.push(r.tenantId)
  return r.tenantId
}
const contentOf = async (key: string): Promise<Content> =>
  (await owner.query('SELECT v.content FROM vertical_template t JOIN vertical_template_version v ON v.id = t.current_version_id WHERE t.key = $1', [key])).rows[0].content
const names = (services: { name: string }[]) => services.map((s) => s.name).sort()

before(() => owner.connect())

after(async () => {
  // A test that failed inside its transaction must not make the cleanup fail too.
  await owner.query('ROLLBACK')
  await cleanupTenants(owner, tenants)
  await owner.query('BEGIN')
  await owner.query('SET LOCAL session_replication_role = replica')
  for (const table of ['subscription_event', 'tenant_subscription', 'tenant_account', 'member']) await owner.query(`DELETE FROM ${table} WHERE organization_id = ANY($1)`, [tenants])
  await owner.query('DELETE FROM organization WHERE id = ANY($1)', [tenants])
  await owner.query('DELETE FROM vertical_template WHERE id = ANY($1)', [templateIds])
  await owner.query('DELETE FROM vertical_template_version WHERE template_id = ANY($1)', [templateIds])
  await owner.query('DELETE FROM session WHERE user_id LIKE $1', [`u-${run}-%`])
  await owner.query('DELETE FROM "user" WHERE id LIKE $1', [`u-${run}-%`])
  await owner.query('COMMIT')
  await owner.end()
  await app.$client.end()
  await app2.$client.end()
})

test('register: the owner, the free plan, the template copied, and the sessions with no business get it', async () => {
  const userId = await newUser()
  const session = await addSession(userId, null)
  const tenantId = await register({ userId })
  const q = async (text: string) => (await owner.query(text, [tenantId])).rows
  assert.deepEqual(await q('SELECT user_id, role FROM member WHERE organization_id = $1'), [{ user_id: userId, role: 'owner' }])
  assert.deepEqual(
    await q('SELECT s.status, v.price_cents, v.plan_id = (SELECT free_plan_id FROM trial_policy) AS free FROM tenant_subscription s JOIN plan_version v ON v.id = s.plan_version_id WHERE s.organization_id = $1'),
    [{ status: 'active', price_cents: 0, free: true }],
  )
  assert.deepEqual(await q('SELECT actor_id FROM subscription_event WHERE organization_id = $1'), [{ actor_id: userId }])
  assert.equal(await activeOf(session), tenantId)

  const content = await contentOf('barberia')
  const profile = await onboarding.profile(tenantId)
  assert.deepEqual([profile?.templateKey, profile?.terminology, profile?.fields, profile?.policies, profile?.canChangeTemplate], ['barberia', content.terminology, content.fields, content.policies, true])
  assert.deepEqual(names(profile!.services), names(content.services))
  assert.equal(await onboarding.profile(`org-${randomUUID()}`), null)
})

test('register: the calling session moves to the new business, and so do those left in one the user no longer belongs to', async () => {
  const employer = await register()
  const userId = await newUser()
  await owner.query("INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, 'recepcion', now())", [randomUUID(), employer, userId])
  const [calling, working, removed] = [await addSession(userId, employer), await addSession(userId, employer), await addSession(userId, 'left-business')]
  const someoneElse = await addSession(await newUser(), null)
  const tenantId = await register({ userId, sessionId: calling })
  assert.deepEqual([await activeOf(calling), await activeOf(working), await activeOf(removed), await activeOf(someoneElse)], [tenantId, employer, tenantId, null])
})

test('register: an owner whose session has no business (staff created it meanwhile) gets the one they own', async () => {
  const userId = await newUser()
  const tenantId = await register({ userId })
  const session = await addSession(userId, null)
  assert.equal(await onboarding.register({ name: 'Otro', slug: `own-${run}-again`, templateKey: 'barberia', userId, sessionId: session }), 'already_owner')
  assert.equal(await activeOf(session), tenantId)
})

test('register: a taken slug or an unknown type creates nothing', async () => {
  const slug = `own-${run}-taken`
  await register({ slug })
  const userId = await newUser()
  const input = { name: 'Otro', slug, templateKey: 'barberia', userId }
  assert.equal(await onboarding.register(input), 'slug_taken')
  assert.equal(await onboarding.register({ ...input, slug: `${slug}-2`, templateKey: 'nope' }), 'template_not_found')
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM member WHERE user_id = $1', [userId])).rows[0].n, 0)
})

test('register: one business per owner, also when two requests race', async () => {
  const userId = await newUser()
  const input = (slug: string) => ({ name: 'Mi negocio', slug: `own-${run}-${slug}`, templateKey: 'barberia', userId })
  const results = await Promise.all([onboarding.register(input('r1')), makeBusinessOnboarding(app2).register(input('r2'))])
  const created = results.filter((r) => typeof r !== 'string')
  tenants.push(...created.map((r) => r.tenantId))
  assert.equal(created.length, 1)
  assert.ok(results.includes('already_owner'))
})

test('change type: the configuration and untouched samples are replaced; added and edited services stay', async () => {
  const tenantId = await register()
  const barber = await contentOf('barberia')
  const clinic = await contentOf('consultorio')
  const [edited, ...untouched] = barber.services
  await withTenant(app, tenantId, async (tx) => {
    await tx.update(schema.service).set({ durationMin: 55 }).where(eq(schema.service.name, edited!.name))
    await tx.insert(schema.service).values({ tenantId, name: 'Propio', durationMin: 40 })
  })
  assert.equal(await onboarding.changeTemplate(tenantId, 'consultorio'), 'ok')
  const profile = await onboarding.profile(tenantId)
  assert.deepEqual([profile?.templateKey, profile?.terminology, profile?.fields, profile?.policies], ['consultorio', clinic.terminology, clinic.fields, clinic.policies])
  assert.deepEqual(names(profile!.services), names([...clinic.services, edited!, { name: 'Propio' }]))
  assert.ok(untouched.length > 0)
  // The same type again (a repeated request) adds nothing.
  assert.equal(await onboarding.changeTemplate(tenantId, 'consultorio'), 'ok')
  assert.deepEqual((await onboarding.profile(tenantId))!.services, profile!.services)
  assert.equal(await onboarding.changeTemplate(tenantId, 'nope'), 'template_not_found')
  assert.equal(await onboarding.changeTemplate(`org-${randomUUID()}`, 'barberia'), 'tenant_not_found')
})

test('register: samples keep their price, as a fixed one, or none when the template sets none', async () => {
  const content = await contentOf('barberia')
  const expected = content.services.map((s) => [s.name, s.priceCents === null ? null : { kind: 'fixed', amountCents: s.priceCents }])
  const stored = (await makeServiceRepository(app).list(await register(), true)).map((s) => [s.name, s.price])
  assert.deepEqual(Object.fromEntries(stored), Object.fromEntries(expected))
})

test('change type: a sample with only its price edited stays, and so does an archived one', async () => {
  const tenantId = await register()
  const services = makeServiceRepository(app)
  const [priced, archived, ...untouched] = await services.list(tenantId, false)
  await services.update(tenantId, priced!.id, { price: { kind: 'from', amountCents: 123 } })
  await services.update(tenantId, archived!.id, { archived: true })
  assert.equal(await onboarding.changeTemplate(tenantId, 'consultorio'), 'ok')
  const after = await services.list(tenantId, true)
  const kept = (id: string) => after.some((s) => s.id === id)
  assert.ok(kept(priced!.id) && kept(archived!.id))
  assert.ok(!untouched.some((s) => kept(s.id)))
  // The profile lists active services only.
  assert.equal((await onboarding.profile(tenantId))!.services.some((s) => s.id === archived!.id), false)
})

test('profile: a hidden service is listed and says so', async () => {
  const tenantId = await register()
  const services = makeServiceRepository(app)
  const [hidden, shown] = await services.list(tenantId, false)
  await services.update(tenantId, hidden!.id, { hidden: true })
  const listed = (await onboarding.profile(tenantId))!.services
  assert.deepEqual([hidden!, shown!].map((s) => listed.find((l) => l.id === s.id)?.hidden), [true, false])
})

test('change type: a service edited at the same time is either kept or gone, never a deadlock', async () => {
  const tenantId = await register()
  const [sample] = await makeServiceRepository(app).list(tenantId, false)
  const [changed, edited] = await Promise.all([onboarding.changeTemplate(tenantId, 'consultorio'), makeServiceRepository(app2).update(tenantId, sample!.id, { hidden: true })])
  assert.equal(changed, 'ok')
  const kept = (await makeServiceRepository(app).list(tenantId, true)).some((s) => s.id === sample!.id)
  assert.equal(kept, edited !== 'not_found')
})

test('change type: the type it already has changes nothing, also after staff publish a newer version', async () => {
  const catalog = makeTemplateCatalog(app)
  const content = await contentOf('barberia')
  const key = `own-${run}`
  const v1 = await catalog.create({ key, name: 'Tipo de prueba', content, actorId: 'test' })
  assert.ok(v1 !== 'key_taken')
  templateIds.push(v1.id)
  const tenantId = await register({ templateKey: key })
  const before = await onboarding.profile(tenantId)
  const newer = { ...content, policies: { ...content.policies, slotIntervalMin: content.policies.slotIntervalMin + 5 }, services: [{ name: 'Nuevo', durationMin: 25 }] }
  const v2 = await catalog.publishVersion(v1.id, { name: 'Tipo de prueba', content: newer, baseVersionId: v1.current.id, actorId: 'test' })
  assert.ok(typeof v2 !== 'string')
  assert.equal(await onboarding.changeTemplate(tenantId, key), 'ok')
  assert.deepEqual(await onboarding.profile(tenantId), before)
  const { rows } = await owner.query('SELECT template_version_id FROM tenant_account WHERE organization_id = $1', [tenantId])
  assert.equal(rows[0].template_version_id, v1.current.id)
})

const book = async (tenantId: string) => {
  const agenda = await seedAgenda(app, tenantId)
  return `INSERT INTO appointment (tenant_id, status, location_id, professional_id, service_id, starts_at, ends_at, occupied_from, occupied_to, created_by)
    VALUES ('${tenantId}', 'cancelled', '${agenda.locationId}', '${agenda.professionalId}', '${agenda.serviceId}', '2030-01-07T15:00Z', '2030-01-07T15:30Z', '2030-01-07T15:00Z', '2030-01-07T15:30Z', 'test')`
}

test('change type: refused once there is an appointment, even cancelled, and while suspended', async () => {
  const booked = await register()
  await owner.query(await book(booked))
  assert.equal(await onboarding.changeTemplate(booked, 'consultorio'), 'has_appointments')
  const profile = await onboarding.profile(booked)
  assert.deepEqual([profile?.templateKey, profile?.canChangeTemplate], ['barberia', false])

  const suspended = await register()
  await owner.query('UPDATE tenant_account SET suspended_at = now() WHERE organization_id = $1', [suspended])
  assert.equal(await onboarding.changeTemplate(suspended, 'consultorio'), 'suspended')
  assert.equal((await onboarding.profile(suspended))?.templateKey, 'barberia')
})

test('change type: waits for a first booking in flight and then sees it', async () => {
  const tenantId = await register()
  const insert = await book(tenantId)
  await owner.query('BEGIN')
  await owner.query(insert)
  const change = onboarding.changeTemplate(tenantId, 'consultorio')
  // Long enough for the change to reach the lock; it cannot finish before the booking commits.
  const first = await Promise.race([change, new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))])
  await owner.query('COMMIT')
  assert.equal(first, 'waiting')
  assert.equal(await change, 'has_appointments')
})
