// Integration test (NA-13): invitations, members and their place in the agenda. Needs the local Postgres
// (`docker compose up -d`, `pnpm --filter @saas/db db:migrate`, `pnpm --filter @saas/db db:app-role`).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { inspect } from 'node:util'
import pg from 'pg'
import { createDb, makeBookingRepository, makePlanCatalog, makeTeamRepository, type TeamRole } from '../src/index.ts'
import { cleanupTenants, seedAgenda } from './fixtures.ts'

const OWNER_URL = process.env.DATABASE_URL ?? 'postgres://saas:saas@localhost:5433/saas'
const APP_URL = process.env.APP_DATABASE_URL ?? 'postgres://saas_app:saas_app@localhost:5433/saas'

// Core's rules (`mayManageRole`, `INVITATION_DAYS`, `MAX_INVITATIONS_PER_DAY`), repeated: db does not import core.
const rules = {
  mayManageRole: (actor?: string | null, target?: string | null) => actor === 'owner' || (actor === 'admin' && target !== 'owner'),
  invitationDays: 7,
  maxInvitationsPerDay: 20,
}
const owner = new pg.Client({ connectionString: OWNER_URL })
const [app, app2] = [createDb(APP_URL), createDb(APP_URL)]
const [team, team2] = [makeTeamRepository(app, rules), makeTeamRepository(app2, rules)]
const run = randomUUID().slice(0, 8)
const tenants: string[] = []
const plans: string[] = []
const now = new Date()
const DAY = 86_400_000
let n = 0

const q = async (text: string, values: unknown[] = []) => (await owner.query(text, values)).rows
const emailOf = (userId: string) => `${userId}@example.test`
const newUser = async (over: { name?: string; verified?: boolean } = {}) => {
  const id = `tm-${run}-${++n}`
  await q('INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, $4, now(), now())', [id, over.name ?? id, emailOf(id), over.verified ?? true])
  return id
}
const addMember = async (tenantId: string, role: string, userId?: string, joinedAt = new Date()) => {
  const user = userId ?? (await newUser())
  const id = randomUUID()
  await q('INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4, $5)', [id, tenantId, user, role, joinedAt])
  return { id, userId: user }
}
/** A business with an owner, and a plan when it has limits. */
const business = async (limits?: { maxProfessionals?: number; maxLocations?: number }) => {
  const id = `tm-${run}-org-${++n}`
  tenants.push(id)
  await q('INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())', [id])
  await q('INSERT INTO tenant_account (organization_id) VALUES ($1)', [id])
  if (limits) {
    const catalog = makePlanCatalog(app)
    const terms = { priceCents: 0, currency: 'USD', maxProfessionals: null, maxLocations: null, maxBookingsPerMonth: null, whatsappCredits: 0, smsCredits: 0, modules: [], ...limits }
    const plan = await catalog.create({ code: `tm-${run}-${n}`, name: 'Plan', terms, actorId: 's' })
    if (plan === 'code_taken') throw new Error(plan)
    plans.push(plan.id)
    await catalog.assignPlan(id, plan.id, { actorId: 's', reason: 'r' })
  }
  // Well before `now`: pg writes these dates in the machine's zone, so "just now" would sort differently in each.
  return { id, owner: await addMember(id, 'owner', undefined, new Date(now.getTime() - 2 * DAY)) }
}
const invite = (tenantId: string, actorId: string, email: string, role: TeamRole, at = now) => team.invite({ tenantId, actorId, email, role, now: at })
const invited = async (tenantId: string, actorId: string, userId: string, role: TeamRole, at = now) => {
  const r = await invite(tenantId, actorId, emailOf(userId), role, at)
  if (typeof r === 'string') throw new Error(r)
  return r
}
const accept = (invitationId: string, userId: string, sessionId?: string, at = now) => team.accept({ invitationId, userId, sessionId, now: at })
/** A new person who joined with that role by invitation. */
const joined = async (tenantId: string, actorId: string, role: TeamRole) => {
  const userId = await newUser()
  assert.deepEqual(await accept((await invited(tenantId, actorId, userId, role)).id, userId), { tenantId })
  const [row] = await q('SELECT id FROM member WHERE organization_id = $1 AND user_id = $2', [tenantId, userId])
  return { id: row.id as string, userId }
}
const rolesOf = async (tenantId: string, userId: string) => (await q('SELECT role FROM member WHERE organization_id = $1 AND user_id = $2', [tenantId, userId])).map((r) => r.role)
const prosOf = (tenantId: string) => q('SELECT id, user_id, name, archived_at IS NULL AS active FROM professional WHERE tenant_id = $1 ORDER BY created_at', [tenantId])
const addSession = async (userId: string, active: string | null) => {
  const id = randomUUID()
  await q("INSERT INTO session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at) VALUES ($1, $1, $2, $3, now() + interval '1 day', now(), now())", [id, userId, active])
  return id
}
const activeOf = async (id: string) => (await q('SELECT active_organization_id AS a FROM session WHERE id = $1', [id]))[0].a
const suspend = (tenantId: string) => q('UPDATE tenant_account SET suspended_at = now() WHERE organization_id = $1', [tenantId])

before(() => owner.connect())

after(async () => {
  await owner.query('ROLLBACK')
  await cleanupTenants(owner, tenants)
  await q('BEGIN')
  await q('SET LOCAL session_replication_role = replica')
  for (const table of ['subscription_event', 'tenant_subscription', 'tenant_account', 'member', 'invitation']) await q(`DELETE FROM ${table} WHERE organization_id = ANY($1)`, [tenants])
  await q('DELETE FROM organization WHERE id = ANY($1)', [tenants])
  await q('DELETE FROM plan_version WHERE plan_id = ANY($1)', [plans])
  await q('DELETE FROM plan WHERE id = ANY($1)', [plans])
  await q('DELETE FROM session WHERE user_id LIKE $1', [`tm-${run}-%`])
  await q('DELETE FROM "user" WHERE id LIKE $1', [`tm-${run}-%`])
  await q('COMMIT')
  await owner.end()
  await app.$client.end()
  await app2.$client.end()
})

// --- Invitations ---------------------------------------------------------------------------------------

test('invite: pending for 7 days, and inviting again in any case leaves only the last one', async () => {
  const b = await business()
  const ana = await newUser()
  const first = await invited(b.id, b.owner.userId, ana, 'recepcion')
  assert.deepEqual([first.businessName, first.expiresAt.getTime() - now.getTime(), first.professionalsFull], [b.id, 7 * DAY, false])
  await q('UPDATE invitation SET email = upper(email) WHERE id = $1', [first.id])
  const second = await invited(b.id, b.owner.userId, ana, 'admin')
  assert.deepEqual((await team.team(b.id, now)).invitations, [{ id: second.id, email: emailOf(ana), role: 'admin', expiresAt: second.expiresAt }])
  assert.equal(await accept(first.id, ana), 'not_found')
  assert.deepEqual(await accept(second.id, ana), { tenantId: b.id })
  assert.deepEqual(await rolesOf(b.id, ana), ['admin'])
  assert.equal(await invite(b.id, b.owner.userId, emailOf(ana), 'recepcion'), 'already_member')
})

test('an admin neither invites, cancels nor replaces an owner; other members do nothing', async () => {
  const b = await business()
  const [admin, reception] = [await addMember(b.id, 'admin'), await addMember(b.id, 'recepcion')]
  const ana = await newUser()
  const asOwner = await invited(b.id, b.owner.userId, ana, 'owner')
  const cancel = (actorId: string) => team.cancel({ tenantId: b.id, actorId, invitationId: asOwner.id, now })
  assert.equal(await invite(b.id, admin.userId, 'x@example.test', 'owner'), 'forbidden')
  assert.equal(await invite(b.id, admin.userId, emailOf(ana), 'recepcion'), 'forbidden')
  assert.equal(await cancel(admin.userId), 'forbidden')
  assert.equal(await cancel(reception.userId), 'forbidden')
  assert.equal(await invite(b.id, reception.userId, 'x@example.test', 'recepcion'), 'forbidden')
  assert.equal((await team.team(b.id, now)).invitations[0]?.id, asOwner.id)
  assert.equal(await cancel(b.owner.userId), 'ok')
  assert.equal(await accept(asOwner.id, ana), 'not_found')
  assert.equal(await cancel(b.owner.userId), 'not_found')
  // Expired: nobody's to protect any more.
  const old = await invited(b.id, b.owner.userId, ana, 'owner', new Date(now.getTime() - 8 * DAY))
  assert.equal(typeof (await invite(b.id, admin.userId, emailOf(ana), 'recepcion')), 'object')
  assert.equal(await accept(old.id, ana), 'not_found')
})

test('at most 20 invitations in 24 hours, by one business and by one person across businesses', async () => {
  const [a, b] = [await business(), await business()]
  const admin = await addMember(a.id, 'admin')
  await addMember(b.id, 'admin', admin.userId)
  // Replaced and cancelled ones count too: the same address over and over is still mail.
  for (let i = 0; i < 20; i++) assert.equal(typeof (await invite(a.id, admin.userId, 'again@example.test', 'recepcion')), 'object')
  assert.equal(await invite(a.id, a.owner.userId, 'other@example.test', 'recepcion'), 'too_many')
  assert.equal(await invite(b.id, admin.userId, 'other@example.test', 'recepcion'), 'too_many')
  assert.equal(typeof (await invite(b.id, b.owner.userId, 'other@example.test', 'recepcion')), 'object')
  assert.equal(typeof (await invite(a.id, admin.userId, 'other@example.test', 'recepcion', new Date(now.getTime() + DAY + 1000))), 'object')
})

test("one person's limit holds when they invite from two businesses at once", async () => {
  for (let i = 0; i < 5; i++) {
    const [a, b] = [await business(), await business()]
    const admin = await addMember(a.id, 'admin')
    await addMember(b.id, 'admin', admin.userId)
    // 19 already, 10 in one business and 9 in the other, so neither reaches its own limit.
    for (let k = 0; k < 19; k++) await q("INSERT INTO invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id) VALUES ($1, $2, 'z@example.test', 'recepcion', 'canceled', now(), now(), $3)", [randomUUID(), k < 10 ? a.id : b.id, admin.userId])
    const results = await Promise.all([[team, a.id] as const, [team2, b.id] as const].map(([t, tenantId]) => t.invite({ tenantId, actorId: admin.userId, email: 'y@example.test', role: 'recepcion', now })))
    assert.deepEqual(results.map((r) => (typeof r === 'string' ? r : 'invited')).sort(), ['invited', 'too_many'])
  }
})

test('expiry and limits hold with a database session outside UTC', async () => {
  const b = await business()
  const ana = await newUser()
  await app2.$client.query("SET TIME ZONE 'Pacific/Kiritimati'")
  const r = await team2.invite({ tenantId: b.id, actorId: b.owner.userId, email: emailOf(ana), role: 'recepcion', now })
  if (typeof r === 'string') throw new Error(r)
  assert.equal(r.expiresAt.getTime(), (await team.team(b.id, now)).invitations[0]!.expiresAt.getTime())
  assert.equal(await team2.accept({ invitationId: r.id, userId: ana, now: new Date(now.getTime() + 7 * DAY + 1000) }), 'not_found')
  assert.deepEqual(await team2.accept({ invitationId: r.id, userId: ana, now: new Date(now.getTime() + 7 * DAY - 1000) }), { tenantId: b.id })
  await app2.$client.query('RESET TIME ZONE')
})

test("another business's members and invitations read as not found and stay as they are", async () => {
  const [a, b] = [await business(), await business()]
  const [theirs, ana] = [await addMember(b.id, 'recepcion'), await newUser()]
  const pending = await invited(b.id, b.owner.userId, ana, 'recepcion')
  const as = { tenantId: a.id, actorId: a.owner.userId, now }
  assert.equal(await team.remove({ ...as, memberId: theirs.id }), 'not_found')
  assert.equal(await team.changeRole({ ...as, memberId: theirs.id, role: 'admin' }), 'not_found')
  assert.equal(await team.cancel({ ...as, invitationId: pending.id }), 'not_found')
  assert.equal(await team.remove({ ...as, tenantId: b.id, memberId: theirs.id }), 'forbidden')
  assert.deepEqual(await rolesOf(b.id, theirs.userId), ['recepcion'])
  assert.equal((await team.team(b.id, now)).invitations.length, 1)
})

// --- Joining -------------------------------------------------------------------------------------------

test('accept: only the verified account with that email; the calling session moves to the business', async () => {
  const [own, b] = [await business(), await business()]
  const [ana, other] = [own.owner.userId, await newUser()]
  const unverified = await newUser({ verified: false })
  const [here, elsewhere] = [await addSession(ana, own.id), await addSession(ana, own.id)]
  const { id, expiresAt } = await invited(b.id, b.owner.userId, ana, 'recepcion')
  assert.deepEqual(await team.invitationsOf(ana, now), [{ businessName: b.id, role: 'recepcion', expiresAt }])
  assert.deepEqual(await team.invitationsOf(other, now), [])
  assert.equal(await accept(id, other), 'not_found')
  const toUnverified = await invited(b.id, b.owner.userId, unverified, 'admin')
  assert.deepEqual(await team.invitationsOf(unverified, now), [])
  assert.equal(await accept(toUnverified.id, unverified), 'not_found')
  assert.equal(await accept(randomUUID(), ana), 'not_found')
  assert.deepEqual(await accept(id, ana, here), { tenantId: b.id })
  assert.deepEqual([await activeOf(here), await activeOf(elsewhere)], [b.id, own.id])
  assert.deepEqual([await rolesOf(own.id, ana), await rolesOf(b.id, ana)], [['owner'], ['recepcion']])
  assert.deepEqual(await prosOf(b.id), [])
})

test('an invited person is told only about invitations that can still be accepted', async () => {
  const b = await business()
  const ana = await newUser()
  const told = async (at = now) => (await team.invitationsOf(ana, at)).length
  const { id } = await invited(b.id, b.owner.userId, ana, 'recepcion')
  assert.deepEqual([await told(), await told(new Date(now.getTime() + 7 * DAY + 1000))], [1, 0])
  await team.cancel({ tenantId: b.id, actorId: b.owner.userId, invitationId: id, now })
  assert.equal(await told(), 0)
  await accept((await invited(b.id, b.owner.userId, ana, 'recepcion')).id, ana)
  assert.equal(await told(), 0)
})

test('accepting when already a member by another way keeps the one membership and its role', async () => {
  const b = await business()
  const ana = await newUser()
  const { id } = await invited(b.id, b.owner.userId, ana, 'admin')
  await addMember(b.id, 'recepcion', ana)
  assert.deepEqual(await accept(id, ana), { tenantId: b.id })
  assert.deepEqual(await rolesOf(b.id, ana), ['recepcion'])
  assert.equal(await accept(id, ana), 'not_found')
})

test("an id Postgres cannot take reads as not found, and a database failure never carries the invitation's id", async () => {
  const b = await business()
  const by = { tenantId: b.id, actorId: b.owner.userId, now }
  assert.equal(await accept('a\0b', b.owner.userId), 'not_found')
  assert.equal(await team.cancel({ ...by, invitationId: 'a\0b' }), 'not_found')
  assert.equal(await team.remove({ ...by, memberId: 'a\0b' }), 'not_found')
  assert.equal(await team.changeRole({ ...by, memberId: 'a\0b', role: 'admin' }), 'not_found')
  const down = createDb('postgres://nobody:nothing@localhost:1/none')
  const id = randomUUID()
  await assert.rejects(makeTeamRepository(down, rules).accept({ invitationId: id, userId: 'u', now }), (e) => !inspect(e, { depth: 5 }).includes(id))
  await down.$client.end()
})

test('accepting twice at once makes one member', async () => {
  const b = await business()
  const ana = await newUser()
  const { id } = await invited(b.id, b.owner.userId, ana, 'profesional')
  const results = await Promise.all([team, team2].map((t) => t.accept({ invitationId: id, userId: ana, now })))
  assert.deepEqual(results.map((r) => typeof r).sort(), ['object', 'string'])
  assert.deepEqual(await rolesOf(b.id, ana), ['profesional'])
  assert.equal((await prosOf(b.id)).length, 1)
})

test('a professional joins the agenda: the first location is created once, and an empty name becomes the email', async () => {
  const b = await business()
  const nameless = await newUser({ name: '  ' })
  await accept((await invited(b.id, b.owner.userId, nameless, 'profesional')).id, nameless)
  const ana = await joined(b.id, b.owner.userId, 'profesional')
  assert.deepEqual((await prosOf(b.id)).map((p) => [p.user_id, p.name, p.active]), [[nameless, nameless, true], [ana.userId, ana.userId, true]])
  assert.deepEqual(await q('SELECT name, time_zone FROM location WHERE tenant_id = $1', [b.id]), [{ name: 'Principal', time_zone: 'America/Guayaquil' }])
  const view = await team.team(b.id, now)
  assert.deepEqual(view.members.map((m) => [m.role, m.professional?.hasHours]), [['owner', undefined], ['profesional', false], ['profesional', false]])
  assert.deepEqual(view.professionals, { used: 2, limit: null })
  await q("INSERT INTO professional_hours (tenant_id, professional_id, weekday, start_time, end_time) SELECT tenant_id, id, 1, '08:00', '18:00' FROM professional WHERE tenant_id = $1 AND user_id = $2", [b.id, ana.userId])
  const hours = new Map((await team.team(b.id, now)).members.map((m) => [m.userId, m.professional?.hasHours]))
  assert.deepEqual([hours.get(ana.userId), hours.get(nameless)], [true, false])
})

test('a full plan: inviting says so, joining as professional is refused whole, other roles join', async () => {
  const b = await business({ maxProfessionals: 1 })
  await joined(b.id, b.owner.userId, 'profesional')
  const ana = await newUser()
  const pending = await invited(b.id, b.owner.userId, ana, 'profesional')
  assert.equal(pending.professionalsFull, true)
  assert.deepEqual(await accept(pending.id, ana), { planLimit: 'maxProfessionals' })
  assert.deepEqual(await rolesOf(b.id, ana), [])
  assert.equal((await team.team(b.id, now)).invitations[0]?.id, pending.id)
  const reception = await joined(b.id, b.owner.userId, 'recepcion')
  assert.deepEqual(await team.changeRole({ tenantId: b.id, actorId: b.owner.userId, memberId: reception.id, role: 'profesional', now }), { planLimit: 'maxProfessionals' })
  assert.deepEqual(await rolesOf(b.id, reception.userId), ['recepcion'])
})

test('a plan without locations refuses the first professional, leaving nothing behind', async () => {
  const b = await business({ maxLocations: 0 })
  const ana = await newUser()
  assert.deepEqual(await accept((await invited(b.id, b.owner.userId, ana, 'profesional')).id, ana), { planLimit: 'maxLocations' })
  assert.deepEqual([await rolesOf(b.id, ana), await prosOf(b.id)], [[], []])
})

test('two people for the last place: exactly one joins', async () => {
  const b = await business({ maxProfessionals: 1 })
  const people = [await newUser(), await newUser()]
  const ids = [(await invited(b.id, b.owner.userId, people[0]!, 'profesional')).id, (await invited(b.id, b.owner.userId, people[1]!, 'profesional')).id]
  const results = await Promise.all([team, team2].map((t, i) => t.accept({ invitationId: ids[i]!, userId: people[i]!, now })))
  assert.equal(results.filter((r) => typeof r === 'object' && 'tenantId' in r).length, 1)
  assert.equal((await prosOf(b.id)).length, 1)
})

// --- Members -------------------------------------------------------------------------------------------

test('roles and the agenda: reception joins and leaves it, admin keeps it; the same record comes back', async () => {
  const b = await business()
  const ana = await joined(b.id, b.owner.userId, 'recepcion')
  const to = (role: TeamRole) => team.changeRole({ tenantId: b.id, actorId: b.owner.userId, memberId: ana.id, role, now })
  assert.deepEqual(await to('profesional'), { upcomingAppointments: 0 })
  const [pro] = await prosOf(b.id)
  assert.deepEqual([pro.user_id, pro.active], [ana.userId, true])
  await to('admin')
  assert.deepEqual(await prosOf(b.id), [pro])
  await to('recepcion')
  assert.deepEqual(await prosOf(b.id), [{ ...pro, active: false }])
  await to('profesional')
  assert.deepEqual(await prosOf(b.id), [pro])
})

test('removing a professional: access and place end, history stays and comes back with them', async () => {
  const b = await business({ maxProfessionals: 1 })
  const ana = await joined(b.id, b.owner.userId, 'profesional')
  const [pro] = await prosOf(b.id)
  const [loc] = await q('SELECT id FROM location WHERE tenant_id = $1', [b.id])
  const [svc] = await q("INSERT INTO service (tenant_id, name, duration_min) VALUES ($1, 'Corte', 30) RETURNING id", [b.id])
  const appointment = (hours: number, status: string, holdHours: number | null = null) => {
    const at = (h: number) => new Date(now.getTime() + h * 3_600_000)
    return q(
      `INSERT INTO appointment (tenant_id, location_id, professional_id, service_id, status, starts_at, ends_at, occupied_from, occupied_to, hold_expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $7, $8, 'test')`,
      [b.id, loc.id, pro.id, svc.id, status, at(hours), at(hours + 0.5), holdHours === null ? null : at(holdHours)],
    )
  }
  await appointment(24, 'confirmed')
  await appointment(25, 'pending')
  await appointment(26, 'held', 1)
  await appointment(27, 'held', -1)
  await appointment(28, 'cancelled')
  await appointment(-24, 'completed')
  assert.deepEqual(await team.remove({ tenantId: b.id, actorId: b.owner.userId, memberId: ana.id, now }), { upcomingAppointments: 3 })
  assert.deepEqual(await rolesOf(b.id, ana.userId), [])
  assert.deepEqual(await prosOf(b.id), [{ ...pro, active: false }])
  assert.equal((await q('SELECT id FROM appointment WHERE tenant_id = $1', [b.id])).length, 6)
  assert.deepEqual((await team.team(b.id, now)).professionals, { used: 0, limit: 1 })

  const next = await joined(b.id, b.owner.userId, 'profesional')
  const back = await invited(b.id, b.owner.userId, ana.userId, 'profesional')
  assert.deepEqual(await accept(back.id, ana.userId), { planLimit: 'maxProfessionals' })
  await team.remove({ tenantId: b.id, actorId: b.owner.userId, memberId: next.id, now })
  assert.deepEqual(await accept(back.id, ana.userId), { tenantId: b.id })
  assert.deepEqual((await prosOf(b.id)).filter((p) => p.active), [pro])
})

test('only an owner touches owners, and the last one stays', async () => {
  const b = await business()
  const admin = await addMember(b.id, 'admin')
  const by = (actorId: string, memberId: string) => ({ tenantId: b.id, actorId, memberId, now })
  assert.equal(await team.remove(by(admin.userId, b.owner.id)), 'forbidden')
  assert.equal(await team.changeRole({ ...by(admin.userId, b.owner.id), role: 'recepcion' }), 'forbidden')
  assert.equal(await team.changeRole({ ...by(admin.userId, admin.id), role: 'owner' }), 'forbidden')
  assert.equal(await team.remove(by(b.owner.userId, b.owner.id)), 'last_owner')
  assert.equal(await team.changeRole({ ...by(b.owner.userId, b.owner.id), role: 'admin' }), 'last_owner')
  assert.deepEqual(await team.changeRole({ ...by(b.owner.userId, b.owner.id), role: 'owner' }), { upcomingAppointments: 0 })
  await team.changeRole({ ...by(b.owner.userId, admin.id), role: 'owner' })
  assert.deepEqual(await team.remove(by(admin.userId, b.owner.id)), { upcomingAppointments: 0 })
})

test('two owners demoting or removing each other at once leave one owner', async () => {
  for (let i = 0; i < 10; i++) {
    const b = await business()
    const second = await addMember(b.id, 'owner')
    const results = await Promise.all([
      team.changeRole({ tenantId: b.id, actorId: b.owner.userId, memberId: second.id, role: 'recepcion', now }),
      team2.remove({ tenantId: b.id, actorId: second.userId, memberId: b.owner.id, now }),
    ])
    // The loser is no longer an owner, so what it asked is not theirs to do.
    assert.deepEqual(results.map((r) => (typeof r === 'string' ? r : 'done')).sort(), ['done', 'forbidden'])
    assert.equal((await q("SELECT id FROM member WHERE organization_id = $1 AND role = 'owner'", [b.id])).length, 1)
  }
})

test('invitations end with the rights of who made them', async () => {
  const b = await business()
  const admin = await addMember(b.id, 'admin')
  const second = await addMember(b.id, 'owner')
  await invite(b.id, admin.userId, 'a@example.test', 'admin')
  await invite(b.id, second.userId, 'b@example.test', 'owner')
  await invite(b.id, second.userId, 'c@example.test', 'recepcion')
  const pending = async () => (await team.team(b.id, now)).invitations.map((i) => i.email)
  await team.changeRole({ tenantId: b.id, actorId: b.owner.userId, memberId: second.id, role: 'admin', now })
  assert.deepEqual(await pending(), ['a@example.test', 'c@example.test'])
  await team.remove({ tenantId: b.id, actorId: b.owner.userId, memberId: admin.id, now })
  assert.deepEqual(await pending(), ['c@example.test'])
  assert.equal(await invite(b.id, admin.userId, 'd@example.test', 'recepcion'), 'forbidden')
})

test("a removed member's sessions move to the business they joined first among the rest, or to none", async () => {
  const [b, first, later] = [await business(), await business(), await business()]
  const [ana, eva] = [await addMember(b.id, 'recepcion'), await addMember(b.id, 'recepcion')]
  await addMember(later.id, 'recepcion', ana.userId, new Date(now.getTime() + 1000))
  await addMember(first.id, 'recepcion', ana.userId, new Date(now.getTime() - 1000))
  const sessions = [await addSession(ana.userId, b.id), await addSession(ana.userId, later.id), await addSession(eva.userId, b.id)]
  for (const m of [ana, eva]) await team.remove({ tenantId: b.id, actorId: b.owner.userId, memberId: m.id, now })
  assert.deepEqual(await Promise.all(sessions.map(activeOf)), [first.id, later.id, null])
})

test('a suspended business: its team is shown and nothing about it changes', async () => {
  const b = await business()
  const [ana, reception] = [await newUser(), await addMember(b.id, 'recepcion')]
  const pending = await invited(b.id, b.owner.userId, ana, 'recepcion')
  await suspend(b.id)
  const by = { tenantId: b.id, actorId: b.owner.userId, now }
  assert.equal(await invite(b.id, b.owner.userId, 'x@example.test', 'admin'), 'suspended')
  assert.equal(await team.cancel({ ...by, invitationId: pending.id }), 'suspended')
  assert.equal(await accept(pending.id, ana), 'suspended')
  assert.equal(await team.changeRole({ ...by, memberId: reception.id, role: 'admin' }), 'suspended')
  assert.equal(await team.remove({ ...by, memberId: reception.id }), 'suspended')
  const view = await team.team(b.id, now)
  assert.deepEqual([view.members.length, view.invitations.length], [2, 1])
})

test('a booking and the removal of its professional: refused, or made first and counted', async () => {
  const b = await business()
  const bookings = makeBookingRepository(app2)
  for (let i = 0; i < 10; i++) {
    const ana = await addMember(b.id, 'profesional')
    const agenda = await seedAgenda(app, b.id, { userId: ana.userId })
    const [startsAt, endsAt] = [new Date(now.getTime() + DAY), new Date(now.getTime() + DAY + 1_800_000)]
    const [booked, removed] = await Promise.all([
      bookings.insert({ tenantId: b.id, ...agenda, startsAt, endsAt, occupiedFrom: startsAt, occupiedTo: endsAt, createdBy: 'test', now }),
      team.remove({ tenantId: b.id, actorId: b.owner.userId, memberId: ana.id, now }),
    ])
    assert.deepEqual(removed, { upcomingAppointments: booked === 'professional_not_found' ? 0 : 1 })
  }
})
