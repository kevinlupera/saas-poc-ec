import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { AlreadyOwnerError, ForbiddenError, makeScheduleUseCases, makeServiceUseCases, makeTeamUseCases, type ScheduleStore, type TeamStore, PlanLimitReachedError, SlotTakenError, type Service, type ServiceCatalog, TemplateLockedError, TenantSuspendedError, UnauthenticatedError, type BookAppointment, type BookAppointmentInput, type Principal } from '@saas/core'
import { createMcpServer, type ToolContext } from '../server/mcp/server.ts'
import { bookAppointment, enabledModules, tenantMe } from '../server/utils/endpoints.ts'

const member: Principal = { kind: 'agent', id: 'u1', tenantId: 't1', role: 'profesional' }
const unusedBooking: BookAppointment = async () => {
  throw new Error('bookAppointment not expected in this test')
}
const unusedModules: ToolContext['modules'] = {
  enabledKeys: async () => {
    throw new Error('modules not expected in this test')
  },
}

const unusedOnboarding = new Proxy({} as ToolContext['onboarding'], {
  get: () => async () => {
    throw new Error('onboarding not expected in this test')
  },
})

const unusedServices = new Proxy({} as ToolContext['services'], {
  get: () => async () => {
    throw new Error('services not expected in this test')
  },
})

const unusedTeam = new Proxy({} as ToolContext['team'], {
  get: () => async () => {
    throw new Error('team not expected in this test')
  },
})

const unusedSchedules = new Proxy({} as ToolContext['schedules'], {
  get: () => async () => {
    throw new Error('schedules not expected in this test')
  },
})

async function connect(ctx: Partial<ToolContext> & { principal: ToolContext['principal'] }) {
  const tenants: string[] = []
  const server = createMcpServer({ tokenTenantId: 't1', setTenant: (t) => tenants.push(t), bookAppointment: unusedBooking, modules: unusedModules, onboarding: unusedOnboarding, services: unusedServices, team: unusedTeam, schedules: unusedSchedules, ...ctx })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '0' })
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  return { client, tenants }
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? '')

test('every tool is listed; those that write say so, and only the type change and a removal are destructive', async () => {
  const { client } = await connect({ principal: async () => member })
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), ['accept_invitation', 'api_status', 'book_appointment', 'business_profile', 'business_types', 'cancel_invitation', 'change_business_template', 'change_member_role', 'create_service', 'get_schedule', 'invite_member', 'list_services', 'list_team', 'me', 'my_invitations', 'register_business', 'remove_member', 'set_opening_hours', 'set_professional_hours', 'tenant_me', 'tenant_modules', 'update_service'])
  for (const t of tools) {
    const writes = ['accept_invitation', 'book_appointment', 'cancel_invitation', 'change_business_template', 'change_member_role', 'create_service', 'invite_member', 'register_business', 'remove_member', 'set_opening_hours', 'set_professional_hours', 'update_service'].includes(t.name)
    assert.equal(t.annotations?.readOnlyHint, !writes, t.name)
    if (writes) assert.equal(t.annotations?.destructiveHint, ['change_business_template', 'remove_member'].includes(t.name))
  }
})

test('tenant_me for a member: same tenant and role as the route, kind agent', async () => {
  const { client, tenants } = await connect({ principal: async () => member })
  const r = await client.callTool({ name: 'tenant_me', arguments: {} })
  assert.equal(r.isError, undefined)
  // Same function the HTTP route runs.
  assert.deepEqual(r.structuredContent, JSON.parse(JSON.stringify(tenantMe(member, 't1'))))
  assert.deepEqual(r.structuredContent, { tenantId: 't1', kind: 'agent', role: 'profesional' })
  assert.deepEqual(tenants, ['t1'])
})

test('tenant_me denials all look the same: foreign tenant, lost membership, no tenant claim', async () => {
  const foreign = await connect({ principal: async () => member })
  const lost = await connect({ principal: async () => ({ kind: 'agent', id: 'u1' }) })
  const noClaim = await connect({ tokenTenantId: undefined, principal: async () => ({ kind: 'agent', id: 'u1' }) })
  const results = [
    await foreign.client.callTool({ name: 'tenant_me', arguments: { tenantId: 't2' } }),
    await lost.client.callTool({ name: 'tenant_me', arguments: {} }),
    await noClaim.client.callTool({ name: 'tenant_me', arguments: {} }),
  ]
  for (const r of results) {
    assert.equal(r.isError, true)
    assert.equal(text(r), 'Forbidden')
    assert.equal(r.structuredContent, undefined)
  }
  // Denied attempts are still logged with the tenant they targeted.
  assert.deepEqual(foreign.tenants, ['t2'])
  // No target at all: nothing to log, rather than an empty tenant id.
  assert.deepEqual(noClaim.tenants, [])
})

test('me returns the agent principal; unauthenticated callers get a generic error', async () => {
  const ok = await connect({ principal: async () => member })
  assert.deepEqual((await ok.client.callTool({ name: 'me', arguments: {} })).structuredContent, member)
  const anon = await connect({ principal: async () => { throw new UnauthenticatedError() } })
  const r = await anon.client.callTool({ name: 'me', arguments: {} })
  assert.equal(r.isError, true)
  assert.equal(text(r), 'Unauthorized')
})

test('api_status needs no tenant', async () => {
  const { client } = await connect({ tokenTenantId: undefined, principal: async () => ({ kind: 'agent', id: 'u1' }) })
  assert.deepEqual((await client.callTool({ name: 'api_status', arguments: {} })).structuredContent, { status: 'ok', service: 'saas-api' })
})

test('unexpected tool errors reach the agent as a generic error and are logged', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  const { client } = await connect({ principal: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432') } })
  const r = await client.callTool({ name: 'tenant_me', arguments: {} })
  assert.equal(r.isError, true)
  assert.equal(text(r), 'Internal error')
  assert.match(String(log.mock.calls[0]?.arguments[0]), /ECONNREFUSED/)
})

// --- book_appointment ------------------------------------------------------------------------------------

const receptionist: Principal = { kind: 'agent', id: 'u-rec', tenantId: 't1', role: 'recepcion' }
const pro: Principal = { kind: 'agent', id: 'u-pro', tenantId: 't1', role: 'profesional' }
const args = { professionalId: '7d3c3a50-6f1e-4f7e-9d38-1e1b1f0f2a11', serviceId: '0b6f6c1e-2a7d-4c55-8f0e-3d4e5f6a7b8c', startsAt: '2026-12-14T15:00:00Z' }

/** A fake use case that records its input and books 30 minutes. */
function fakeBooking(fail?: Error) {
  const calls: BookAppointmentInput[] = []
  const book: BookAppointment = async (input) => {
    calls.push(input)
    if (fail) throw fail
    return { id: 'apt-1', status: 'confirmed', locationId: 'loc-1', professionalId: input.professionalId, serviceId: input.serviceId, startsAt: input.startsAt, endsAt: new Date(input.startsAt.getTime() + 30 * 60_000) }
  }
  return { book, calls }
}

test('book_appointment: same result as the route function, booked by the agent user, for any professional with agenda:all', async () => {
  const { book, calls } = fakeBooking()
  const { client, tenants } = await connect({ principal: async () => receptionist, bookAppointment: book })
  const r = await client.callTool({ name: 'book_appointment', arguments: args })
  assert.equal(r.isError, undefined)
  assert.deepEqual(r.structuredContent, await bookAppointment(fakeBooking().book, receptionist, 't1', args))
  assert.deepEqual(r.structuredContent, { id: 'apt-1', status: 'confirmed', locationId: 'loc-1', ...args, endsAt: '2026-12-14T15:30:00.000Z', startsAt: '2026-12-14T15:00:00.000Z' })
  assert.equal(calls[0]!.actorId, 'u-rec')
  assert.equal(calls[0]!.onlyLinkedUserId, undefined)
  assert.deepEqual(tenants, ['t1'])
})

test('book_appointment: agenda:own only books the professional linked to the caller', async () => {
  const { book, calls } = fakeBooking()
  const { client } = await connect({ principal: async () => pro, bookAppointment: book })
  await client.callTool({ name: 'book_appointment', arguments: args })
  assert.equal(calls[0]!.onlyLinkedUserId, 'u-pro')
  // Another professional: the use case denies it, and the tool reads like any other denial.
  const other = await connect({ principal: async () => pro, bookAppointment: fakeBooking(new ForbiddenError('Forbidden')).book })
  assert.equal(text(await other.client.callTool({ name: 'book_appointment', arguments: args })), 'Forbidden')
})

test('book_appointment: slot taken returns the conflict with its alternatives as a tool error', async () => {
  const alternatives = [{ startsAt: new Date('2026-12-14T14:30:00Z'), endsAt: new Date('2026-12-14T15:00:00Z') }]
  const { book } = fakeBooking(new SlotTakenError(alternatives))
  const { client } = await connect({ principal: async () => receptionist, bookAppointment: book })
  const r = await client.callTool({ name: 'book_appointment', arguments: args })
  assert.equal(r.isError, true)
  assert.deepEqual(JSON.parse(text(r)), {
    code: 'slot_taken',
    message: 'That time was just taken',
    alternatives: [{ startsAt: '2026-12-14T14:30:00.000Z', endsAt: '2026-12-14T15:00:00.000Z' }],
  })
})

test('book_appointment: over the plan limit returns plan_limit_reached as a tool error', async () => {
  const { client } = await connect({ principal: async () => receptionist, bookAppointment: fakeBooking(new PlanLimitReachedError('maxBookingsPerMonth')).book })
  const r = await client.callTool({ name: 'book_appointment', arguments: args })
  assert.equal(r.isError, true)
  assert.deepEqual(JSON.parse(text(r)), { code: 'plan_limit_reached', limit: 'maxBookingsPerMonth', message: 'The plan limit maxBookingsPerMonth is reached' })
})

test('book_appointment: a suspended business returns tenant_suspended as a tool error', async () => {
  const { client } = await connect({ principal: async () => receptionist, bookAppointment: fakeBooking(new TenantSuspendedError()).book })
  const r = await client.callTool({ name: 'book_appointment', arguments: args })
  assert.equal(r.isError, true)
  assert.deepEqual(JSON.parse(text(r)), { code: 'tenant_suspended', message: 'The business is suspended: its data is read-only' })
})

test('book_appointment: a foreign tenant or no agenda permission reads Forbidden and books nothing', async () => {
  const { book, calls } = fakeBooking()
  const foreign = await connect({ principal: async () => receptionist, bookAppointment: book })
  const r1 = await foreign.client.callTool({ name: 'book_appointment', arguments: { ...args, tenantId: 't2' } })
  const key: Principal = { kind: 'apiKey', id: 'k1', tenantId: 't1', scopes: ['business:revenue'] }
  const noPerm = await connect({ principal: async () => key, bookAppointment: book })
  const r2 = await noPerm.client.callTool({ name: 'book_appointment', arguments: args })
  for (const r of [r1, r2]) {
    assert.equal(r.isError, true)
    assert.equal(text(r), 'Forbidden')
  }
  assert.equal(calls.length, 0)
})

test('book_appointment: a start without a time zone is rejected before booking', async () => {
  const { book, calls } = fakeBooking()
  const { client } = await connect({ principal: async () => receptionist, bookAppointment: book })
  const r = await client.callTool({ name: 'book_appointment', arguments: { ...args, startsAt: '2026-12-14 10:00' } })
  assert.equal(r.isError, true)
  assert.equal(calls.length, 0)
})

test('tenant_modules: same keys and authorization as the route', async () => {
  const seen: unknown[][] = []
  const modules: ToolContext['modules'] = {
    enabledKeys: async (principal, tenantId) => {
      seen.push([principal.id, tenantId])
      if (tenantId !== 't1') throw new ForbiddenError('Forbidden')
      return ['api-access']
    },
  }
  const { client, tenants } = await connect({ principal: async () => member, modules })
  const r = await client.callTool({ name: 'tenant_modules', arguments: {} })
  assert.equal(r.isError, undefined)
  assert.deepEqual(r.structuredContent, await enabledModules(modules, member, 't1'))
  assert.deepEqual(r.structuredContent, { tenantId: 't1', modules: ['api-access'] })
  assert.deepEqual(tenants, ['t1'])
  const other = await client.callTool({ name: 'tenant_modules', arguments: { tenantId: 't2' } })
  assert.equal(other.isError, true)
  assert.equal(text(other), 'Forbidden')
})

test('onboarding tools: refusals carry their code, denials read Forbidden, and the type change needs confirmation', async () => {
  const calls: unknown[] = []
  const onboarding: ToolContext['onboarding'] = {
    types: async () => [],
    register: async (p, input) => {
      if (p.id === 'owner') throw new AlreadyOwnerError()
      calls.push([p.id, input])
      return { tenantId: 't9' }
    },
    profile: async () => {
      throw new ForbiddenError()
    },
    changeTemplate: async () => {
      calls.push('change')
      throw new TemplateLockedError()
    },
  }
  const body = { name: 'Ana', slug: 'ana', templateKey: 'barberia' }
  const fresh = await connect({ onboarding, tokenTenantId: undefined, principal: async () => ({ kind: 'agent', id: 'new' }) })
  assert.deepEqual((await fresh.client.callTool({ name: 'register_business', arguments: body })).structuredContent, { tenantId: 't9' })
  assert.deepEqual([calls, fresh.tenants], [[['new', body]], ['t9']])
  assert.deepEqual((await fresh.client.callTool({ name: 'business_types', arguments: {} })).structuredContent, { types: [] })
  assert.equal(text(await fresh.client.callTool({ name: 'business_profile', arguments: {} })), 'Forbidden')

  const owner = await connect({ onboarding, principal: async () => ({ kind: 'agent', id: 'owner' }) })
  assert.equal(JSON.parse(text(await owner.client.callTool({ name: 'register_business', arguments: body }))).code, 'already_owner')
  const unconfirmed = await owner.client.callTool({ name: 'change_business_template', arguments: { templateKey: 'consultorio' } })
  assert.equal(unconfirmed.isError, true)
  assert.equal(calls.includes('change'), false)
  assert.equal(JSON.parse(text(await owner.client.callTool({ name: 'change_business_template', arguments: { templateKey: 'consultorio', confirm: true } }))).code, 'has_appointments')
})

test('service tools: same rules as the routes; refusals name the problem, denials read Forbidden', async () => {
  const id = args.serviceId
  const stored: Service = { id, name: 'Corte', description: null, category: null, durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 10, price: { kind: 'fixed', amountCents: 800 }, hidden: false, archivedAt: null }
  const calls: unknown[] = []
  const catalog: ServiceCatalog = {
    list: async (tenantId, includeArchived) => (calls.push(['list', tenantId, includeArchived]), [stored]),
    create: async (tenantId, s) => (calls.push(['create', tenantId, s.name]), { ...stored, ...s }),
    update: async (tenantId, serviceId, change) => (calls.push(['update', tenantId, serviceId, change]), change.archived ? { ...stored, archivedAt: new Date('2026-12-14T15:00:00Z') } : 'suspended'),
  }
  const services = makeServiceUseCases(catalog)
  const admin = await connect({ services, principal: async () => ({ kind: 'agent', id: 'u-adm', tenantId: 't1', role: 'admin' }) })
  const call = (name: string, input: Record<string, unknown>) => admin.client.callTool({ name, arguments: input })
  assert.deepEqual((await call('list_services', {})).structuredContent, { services: [stored] })
  assert.equal(((await call('create_service', { name: ' Barba ', durationMin: 20 })).structuredContent as { name: string }).name, 'Barba')
  assert.equal(((await call('update_service', { serviceId: id, archived: true })).structuredContent as { archivedAt: string }).archivedAt, '2026-12-14T15:00:00.000Z')
  assert.deepEqual(calls, [['list', 't1', false], ['create', 't1', 'Barba'], ['update', 't1', id, { archived: true }]])

  assert.match(text(await call('create_service', { name: 'Barba', durationMin: 2 })), /^durationMin/)
  assert.equal(text(await call('update_service', { serviceId: 'nope', hidden: true })), 'Not found')
  assert.equal(JSON.parse(text(await call('update_service', { serviceId: id, hidden: true }))).code, 'tenant_suspended')

  const front = await connect({ services, principal: async () => receptionist })
  assert.deepEqual((await front.client.callTool({ name: 'list_services', arguments: { includeArchived: true } })).structuredContent, { services: [stored] })
  for (const [name, input] of [['create_service', { name: 'X', durationMin: 30 }], ['update_service', { serviceId: id, hidden: true }], ['list_services', { tenantId: 't2' }]] as const) {
    assert.equal(text(await front.client.callTool({ name, arguments: input })), 'Forbidden')
  }
})

// --- Team (NA-13) ----------------------------------------------------------------------------------------

function fakeTeam(over: Partial<TeamStore> = {}) {
  const calls: [string, Record<string, unknown>][] = []
  const expiresAt = new Date('2027-01-02T00:00:00Z')
  const store: TeamStore = {
    team: async () => ({
      members: [{ id: 'm1', userId: 'u1', name: 'Ana', email: 'ana@x.co', role: 'owner', joinedAt: expiresAt, professional: null }],
      invitations: [{ id: 'i1', email: 'eva@x.co', role: 'admin', expiresAt }],
      professionals: { used: 0, limit: 1 },
    }),
    invite: async (i) => (calls.push(['invite', { ...i }]), { id: 'i1', businessName: 'Sol', expiresAt, professionalsFull: false }),
    cancel: async (i) => (calls.push(['cancel', { ...i }]), 'ok'),
    changeRole: async (i) => (calls.push(['changeRole', { ...i }]), { upcomingAppointments: 0 }),
    remove: async (i) => (calls.push(['remove', { ...i }]), { upcomingAppointments: 2 }),
    invitationsOf: async () => [{ businessName: 'Sol', role: 'admin', expiresAt }],
    accept: async (i) => (calls.push(['accept', { ...i }]), { tenantId: 't9' }),
    ...over,
  }
  return { team: makeTeamUseCases(store, { send: async () => 'sent' }), calls }
}
const admin: Principal = { kind: 'agent', id: 'u-adm', tenantId: 't1', role: 'admin' }

test('team tools: an admin agent manages the team as itself; other roles and businesses read Forbidden', async () => {
  const { team, calls } = fakeTeam()
  const { client, tenants } = await connect({ principal: async () => admin, team })
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args })
  assert.deepEqual((await call('list_team')).structuredContent, {
    members: [{ id: 'm1', userId: 'u1', name: 'Ana', email: 'ana@x.co', role: 'owner', joinedAt: '2027-01-02T00:00:00.000Z', professional: null }],
    invitations: [{ id: 'i1', email: 'eva@x.co', role: 'admin', expiresAt: '2027-01-02T00:00:00.000Z' }],
    professionals: { used: 0, limit: 1 },
  })
  assert.deepEqual((await call('invite_member', { email: 'Eva@x.co', role: 'recepcion', confirm: true })).structuredContent, { id: 'i1', expiresAt: '2027-01-02T00:00:00.000Z', email: 'sent', professionalsFull: false })
  assert.deepEqual((await call('cancel_invitation', { invitationId: 'i1' })).structuredContent, { id: 'i1', status: 'cancelled' })
  assert.deepEqual((await call('change_member_role', { memberId: 'm2', role: 'recepcion', confirm: true })).structuredContent, { upcomingAppointments: 0 })
  assert.deepEqual((await call('remove_member', { memberId: 'm2', confirm: true })).structuredContent, { upcomingAppointments: 2 })
  assert.deepEqual(calls.map(([name, i]) => [name, i.tenantId, i.actorId]), ['invite', 'cancel', 'changeRole', 'remove'].map((name) => [name, 't1', 'u-adm']))
  assert.ok(tenants.every((t) => t === 't1'))
  assert.equal(text(await call('invite_member', { email: 'eva@x.co', role: 'owner', confirm: true })), 'Forbidden')
  assert.equal(text(await call('remove_member', { tenantId: 't2', memberId: 'm2', confirm: true })), 'Forbidden')
  const reception = await connect({ principal: async () => receptionist, team })
  assert.equal(text(await reception.client.callTool({ name: 'list_team', arguments: {} })), 'Forbidden')
  assert.equal(calls.length, 4)
})

test('team tools that give or end access do nothing without confirm', async () => {
  const { team, calls } = fakeTeam()
  const { client } = await connect({ principal: async () => admin, team })
  for (const [name, args] of [['invite_member', { email: 'eva@x.co', role: 'recepcion' }], ['change_member_role', { memberId: 'm2', role: 'recepcion' }], ['remove_member', { memberId: 'm2' }], ['accept_invitation', { invitationId: 'i1' }]] as const) {
    const r = await client.callTool({ name, arguments: args }).catch((e: unknown) => ({ isError: true, content: [{ text: String(e) }] }))
    assert.equal(r.isError, true, name)
  }
  assert.deepEqual(calls, [])
})

test('my_invitations gives no id; accept_invitation joins as the user; refusals name their code', async () => {
  const nobody: Principal = { kind: 'agent', id: 'u-new' }
  const { team, calls } = fakeTeam()
  const { client } = await connect({ tokenTenantId: undefined, principal: async () => nobody, team })
  assert.deepEqual((await client.callTool({ name: 'my_invitations', arguments: {} })).structuredContent, { invitations: [{ businessName: 'Sol', role: 'admin', expiresAt: '2027-01-02T00:00:00.000Z' }] })
  assert.deepEqual((await client.callTool({ name: 'accept_invitation', arguments: { invitationId: 'i1', confirm: true } })).structuredContent, { tenantId: 't9' })
  assert.equal(calls[0]![1].userId, 'u-new')
  const refused = async (over: Partial<TeamStore>, name: string, args: Record<string, unknown>) => text(await (await connect({ principal: async () => admin, team: fakeTeam(over).team })).client.callTool({ name, arguments: { ...args, confirm: true } }))
  assert.match(await refused({ accept: async () => ({ planLimit: 'maxProfessionals' }) }, 'accept_invitation', { invitationId: 'i1' }), /"plan_limit_reached","limit":"maxProfessionals"/)
  assert.equal(await refused({ accept: async () => 'not_found' }, 'accept_invitation', { invitationId: 'i1' }), 'Not found')
  assert.match(await refused({ remove: async () => 'last_owner' }, 'remove_member', { memberId: 'm1' }), /"last_owner"/)
  assert.match(await refused({ invite: async () => 'too_many' }, 'invite_member', { email: 'a@x.co', role: 'admin' }), /"too_many_invitations"/)
  assert.match(await refused({ invite: async () => 'suspended' }, 'invite_member', { email: 'a@x.co', role: 'admin' }), /"tenant_suspended"/)
  assert.match(await refused({}, 'invite_member', { email: 'nope', role: 'admin' }), /^email /)
})

// --- NA-14: weekly hours -----------------------------------------------------------------------------------

test('schedule tools: a professional reads only their own; writes send the week and name each refusal', async () => {
  const blocks = [{ weekday: 1, start: '09:00', end: '13:00' }]
  const id = args.professionalId
  const stored = { timeZone: 'America/Guayaquil', blocks, professionals: [{ id, name: 'Ana', userId: 'u-pro', blocks }, { id: 'p2', name: 'Luis', userId: 'u2', blocks: [] }] }
  const calls: unknown[] = []
  const as = async (principal: Principal, over: Partial<ScheduleStore> = {}) => {
    const store: ScheduleStore = { get: async () => stored, setOpening: async (...a) => (calls.push(a), stored), setProfessional: async (...a) => (calls.push(a), stored), ...over }
    const { client } = await connect({ principal: async () => principal, schedules: makeScheduleUseCases(store) })
    return (name: string, input: Record<string, unknown> = {}) => client.callTool({ name, arguments: input })
  }
  const boss: Principal = { kind: 'agent', id: 'u-boss', tenantId: 't1', role: 'admin' }
  // The member behind a professional never leaves the API.
  assert.deepEqual((await (await as(pro))('get_schedule')).structuredContent, { ...stored, professionals: [{ id, name: 'Ana', blocks }] })
  assert.equal(text(await (await as(pro))('set_professional_hours', { professionalId: id, blocks })), 'Forbidden')
  const call = await as(boss)
  assert.equal(((await call('set_opening_hours', { blocks })).structuredContent as typeof stored).professionals.length, 2)
  await call('set_professional_hours', { professionalId: id, blocks })
  assert.deepEqual(calls, [['t1', blocks], ['t1', id, blocks]])
  assert.match(text(await call('set_opening_hours', { blocks: [{ weekday: 1, start: '9', end: '10:00' }] })), /^blocks\[0\]\.start/)
  assert.equal(text(await call('set_professional_hours', { professionalId: 'nope', blocks })), 'Not found')
  const refused = await as(boss, { setOpening: async () => ({ outside: [{ id, name: 'Ana', weekdays: [6] }] }), setProfessional: async () => ({ outsideWeekdays: [0] }) })
  const conflict = (r: unknown) => JSON.parse(text(r)) as Record<string, unknown>
  assert.deepEqual({ ...conflict(await refused('set_opening_hours', { blocks })), message: '' }, { code: 'professionals_outside', message: '', weekdays: [], professionals: [{ id, name: 'Ana', weekdays: [6] }] })
  assert.deepEqual({ ...conflict(await refused('set_professional_hours', { professionalId: id, blocks })), message: '' }, { code: 'outside_opening_hours', message: '', weekdays: [0], professionals: [] })
  assert.match(text(await (await as(boss, { setOpening: async () => 'suspended' }))('set_opening_hours', { blocks })), /"tenant_suspended"/)
})
