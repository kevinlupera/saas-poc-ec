import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlanLimitReachedError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import { GRANTABLE_SCOPES } from '../../domain/role.ts'
import { AlreadyMemberError, InvalidInvitationError, LastOwnerError, TeamTargetNotFoundError, TooManyInvitationsError } from '../../domain/team.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { TeamStore } from '../ports/out/team-store.ts'
import { makeTeamUseCases } from './team.ts'

const now = new Date('2026-12-26T12:00:00Z')
const as = (role: Principal['role'], kind: Principal['kind'] = 'user'): Principal => ({ kind, id: 'u1', sessionId: 's1', tenantId: 't1', role })
const key: Principal = { kind: 'apiKey', id: 'k1', tenantId: 't1', scopes: GRANTABLE_SCOPES }
const team = { members: [], invitations: [], professionals: { used: 0, limit: 1 } }
const invited = { id: 'i1', businessName: 'Barbería Sol', expiresAt: now, professionalsFull: true }

function setup(over: Partial<TeamStore> = {}, email: 'sent' | 'failed' | 'uncertain' = 'sent') {
  const calls: [string, unknown][] = []
  const mails: unknown[] = []
  const store: TeamStore = {
    team: async (t) => (calls.push(['team', t]), team),
    invite: async (i) => (calls.push(['invite', i]), invited),
    cancel: async (i) => (calls.push(['cancel', i]), 'ok'),
    changeRole: async (i) => (calls.push(['changeRole', i]), { upcomingAppointments: 0 }),
    remove: async (i) => (calls.push(['remove', i]), { upcomingAppointments: 3 }),
    invitationsOf: async (u) => (calls.push(['invitationsOf', u]), []),
    accept: async (i) => (calls.push(['accept', i]), { tenantId: 't9' }),
    ...over,
  }
  const uc = makeTeamUseCases(store, { send: async (m) => (mails.push(m), email) }, () => now)
  return { uc, calls, mails }
}
type Uc = ReturnType<typeof setup>['uc']
const managing: ((uc: Uc, p: Principal, tenant: string) => Promise<unknown>)[] = [
  (uc, p, t) => uc.team(p, t),
  (uc, p, t) => uc.invite(p, t, { email: 'ana@x.co', role: 'recepcion' }),
  (uc, p, t) => uc.cancel(p, t, 'i1'),
  (uc, p, t) => uc.changeRole(p, t, 'm1', { role: 'recepcion' }),
  (uc, p, t) => uc.remove(p, t, 'm1'),
]

test('managing the team: owner and admin of that business, also through an agent; never another role, business or API key', async () => {
  const { uc, calls } = setup()
  for (const run of managing) {
    for (const p of [as('owner'), as('admin'), as('admin', 'agent')]) await run(uc, p, 't1')
    const allowed = calls.length
    for (const [p, tenant] of [[as('recepcion'), 't1'], [as('profesional'), 't1'], [as('owner'), 't2'], [key, 't1']] as const) await assert.rejects(run(uc, p, tenant), ForbiddenError)
    assert.equal(calls.length, allowed)
  }
})

test('invite: normalized, then emailed; the inviter learns what became of the email and of the plan', async () => {
  for (const email of ['sent', 'failed', 'uncertain'] as const) {
    const { uc, calls, mails } = setup({}, email)
    assert.deepEqual(await uc.invite(as('admin'), 't1', { email: ' Ana@X.co', role: 'profesional' }), { id: 'i1', expiresAt: now, email, professionalsFull: true })
    assert.deepEqual(calls, [['invite', { email: 'ana@x.co', role: 'profesional', tenantId: 't1', actorId: 'u1', now }]])
    assert.deepEqual(mails, [{ to: 'ana@x.co', businessName: 'Barbería Sol', role: 'profesional', invitationId: 'i1' }])
  }
})

test("an owner's invitation is listed to an admin without its id, which they could not use to cancel it", async () => {
  const invitations = (['owner', 'admin'] as const).map((role) => ({ id: `i-${role}`, email: `${role}@x.co`, role, expiresAt: now }))
  const { uc } = setup({ team: async () => ({ ...team, invitations }) })
  assert.deepEqual((await uc.team(as('owner'), 't1')).invitations, invitations)
  assert.deepEqual((await uc.team(as('admin'), 't1')).invitations, [{ ...invitations[0], id: null }, invitations[1]])
})

test('invalid input and naming an owner as admin never reach the store', async () => {
  const { uc, calls } = setup()
  await assert.rejects(uc.invite(as('owner'), 't1', { email: 'ana', role: 'admin' }), InvalidInvitationError)
  await assert.rejects(uc.changeRole(as('owner'), 't1', 'm1', { role: 'member' }), InvalidInvitationError)
  await assert.rejects(uc.invite(as('admin'), 't1', { email: 'ana@x.co', role: 'owner' }), ForbiddenError)
  await assert.rejects(uc.changeRole(as('admin'), 't1', 'm1', { role: 'owner' }), ForbiddenError)
  assert.deepEqual(calls, [])
  await uc.invite(as('owner'), 't1', { email: 'ana@x.co', role: 'owner' })
})

test('each refusal of the store is its own error, and a refused invitation sends nothing', async () => {
  for (const [refusal, error] of [['forbidden', ForbiddenError], ['suspended', TenantSuspendedError], ['already_member', AlreadyMemberError], ['too_many', TooManyInvitationsError]] as const) {
    const { uc, mails } = setup({ invite: async () => refusal })
    await assert.rejects(uc.invite(as('owner'), 't1', { email: 'ana@x.co', role: 'admin' }), error)
    assert.deepEqual(mails, [])
  }
  for (const [refusal, error] of [['not_found', TeamTargetNotFoundError], ['last_owner', LastOwnerError]] as const) {
    await assert.rejects(setup({ remove: async () => refusal }).uc.remove(as('owner'), 't1', 'm1'), error)
    await assert.rejects(setup({ changeRole: async () => refusal }).uc.changeRole(as('owner'), 't1', 'm1', { role: 'admin' }), error)
  }
  await assert.rejects(setup({ cancel: async () => 'not_found' }).uc.cancel(as('owner'), 't1', 'i1'), TeamTargetNotFoundError)
  await assert.rejects(setup({ accept: async () => ({ planLimit: 'maxProfessionals' }) }).uc.accept(as(undefined), 'i1'), (e) => e instanceof PlanLimitReachedError && e.limit === 'maxProfessionals')
})

test('remove: says how many upcoming appointments are left', async () => {
  assert.deepEqual(await setup().uc.remove(as('owner'), 't1', 'm1'), { upcomingAppointments: 3 })
})

test('received and accept: any person, member of nothing included, as themselves; never an API key', async () => {
  const { uc, calls } = setup()
  const nobody: Principal = { kind: 'user', id: 'u2', sessionId: 's2' }
  await uc.received(nobody)
  assert.deepEqual(await uc.accept(nobody, 'i1'), { tenantId: 't9' })
  assert.deepEqual(calls, [['invitationsOf', 'u2'], ['accept', { invitationId: 'i1', userId: 'u2', sessionId: 's2', now }]])
  await assert.rejects(uc.received(key), ForbiddenError)
  await assert.rejects(uc.accept(key, 'i1'), ForbiddenError)
})
