import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BusinessSlugTakenError, OwnerNotFoundError, OwnerUnverifiedError } from '../../domain/business.ts'
import { PlanNotFoundError, TenantNotFoundError } from '../../domain/plan.ts'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { TemplateNotFoundError } from '../../domain/template.ts'
import { ForbiddenError } from '../errors.ts'
import type { BusinessOwner, BusinessProvisioning, OwnerEmailResult } from '../ports/out/business-provisioning.ts'
import { makeBusinessUseCases } from './businesses.ts'

const DAY = 86_400_000
const now = new Date('2026-12-01T12:00:00Z')
const staff = (role: string): Principal => ({ kind: 'user', id: `id-${role}`, ...resolvePlatformAccess({ role, twoFactorEnabled: true }) })
const owner: BusinessOwner = { userId: 'u1', email: 'ana@example.test', name: 'Ana', hasPassword: false }
const input = { name: 'Barbería Ana', slug: 'barberia-ana', ownerEmail: 'ana@example.test', ownerName: 'Ana', templateKey: 'barberia', planId: 'p1', reason: 'Vendido' }

function setup(over: Partial<BusinessProvisioning> = {}, email: OwnerEmailResult = 'sent') {
  const created: unknown[] = []
  const invited: unknown[] = []
  const store: BusinessProvisioning = {
    create: async (i) => {
      created.push(i)
      return { tenantId: 't1', owner }
    },
    firstOwner: async () => ({ owner, businessName: 'Barbería Ana' }),
    ...over,
  }
  const uc = makeBusinessUseCases(
    store,
    {
      invite: async (i) => {
        invited.push(i)
        return email
      },
    },
    { getPolicy: async () => ({ days: 14 }) as never },
  )
  return { uc, created, invited }
}

test('only a superadmin creates a business or invites its owner again', async () => {
  const { uc, created, invited } = setup()
  for (const role of ['soporte', 'finanzas']) {
    await assert.rejects(uc.create(staff(role), input), ForbiddenError)
    await assert.rejects(uc.resendInvitation(staff(role), 't1'), ForbiddenError)
  }
  await assert.rejects(uc.create({ kind: 'user', id: 'o', tenantId: 't1', role: 'owner' }, input), ForbiddenError)
  assert.deepEqual([created, invited], [[], []])
})

test('create: on the plan, or on it as a trial for the policy days; then the owner is invited', async () => {
  const { uc, created, invited } = setup()
  assert.deepEqual(await uc.create(staff('superadmin'), input, now), { tenantId: 't1', ownerEmail: 'ana@example.test', ownerHasPassword: false, email: 'sent' })
  await uc.create(staff('superadmin'), { ...input, trial: true }, now)
  assert.deepEqual(
    created.map((c) => [(c as { trial: boolean }).trial, (c as { trialEndsAt: Date | null }).trialEndsAt, (c as { actorId: string }).actorId]),
    [
      [false, null, 'id-superadmin'],
      [true, new Date(now.getTime() + 14 * DAY), 'id-superadmin'],
    ],
  )
  assert.deepEqual(invited, [{ owner, businessName: 'Barbería Ana', justCreated: true }, { owner, businessName: 'Barbería Ana', justCreated: true }])
})

test('create: a taken slug, an unknown plan or template is named, and nobody is invited', async () => {
  for (const [result, error] of [['slug_taken', BusinessSlugTakenError], ['plan_not_found', PlanNotFoundError], ['template_not_found', TemplateNotFoundError], ['owner_unverified', OwnerUnverifiedError]] as const) {
    const { uc, invited } = setup({ create: async () => result })
    await assert.rejects(uc.create(staff('superadmin'), input), error)
    assert.deepEqual(invited, [])
  }
})

test('invite again: the first owner of the business', async () => {
  const { uc, invited } = setup()
  assert.deepEqual(await uc.resendInvitation(staff('superadmin'), 't1'), { ownerEmail: 'ana@example.test', ownerHasPassword: false, email: 'sent' })
  assert.deepEqual(invited, [{ owner, businessName: 'Barbería Ana', justCreated: false }])
  await assert.rejects(setup({ firstOwner: async () => 'tenant_not_found' }).uc.resendInvitation(staff('superadmin'), 't9'), TenantNotFoundError)
  await assert.rejects(setup({ firstOwner: async () => ({ owner: null, businessName: 'x' }) }).uc.resendInvitation(staff('superadmin'), 't1'), OwnerNotFoundError)
})

test('an email that failed or was not confirmed leaves the business created and says so, on create and on invite again', async () => {
  for (const email of ['failed', 'uncertain'] as const) {
    const { uc, created } = setup({}, email)
    assert.deepEqual(await uc.create(staff('superadmin'), input, now), { tenantId: 't1', ownerEmail: 'ana@example.test', ownerHasPassword: false, email })
    assert.equal(created.length, 1)
    assert.deepEqual(await uc.resendInvitation(staff('superadmin'), 't1'), { ownerEmail: 'ana@example.test', ownerHasPassword: false, email })
  }
})
