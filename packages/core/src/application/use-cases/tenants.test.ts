import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolvePlatformAccess } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { InvalidTenantFilterError, type TenantListFilter } from '../../domain/tenant.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import { ForbiddenError, TwoFactorRequiredError } from '../errors.ts'
import { makeTenantUseCases } from './tenants.ts'

const staff = (role: string, twoFactorEnabled = true): Principal => ({ kind: 'user', id: role, ...resolvePlatformAccess({ role, twoFactorEnabled }) })

function setup() {
  const calls: TenantListFilter[] = []
  const details: string[] = []
  const tenants = makeTenantUseCases({
    list: async (filter) => {
      calls.push(filter)
      return { items: [], page: filter.page, pageSize: filter.pageSize, total: 0, verticals: [] }
    },
    detail: async (tenantId) => {
      details.push(tenantId)
      return 'not_found'
    },
  })
  return { tenants, calls, details }
}

test('every staff role lists tenants, with the filter parsed', async () => {
  const { tenants, calls } = setup()
  for (const role of ['superadmin', 'soporte', 'finanzas']) await tenants.list(staff(role), { status: 'trial', page: '2' })
  assert.equal(calls.length, 3)
  assert.equal(calls[0]!.status, 'trial')
  assert.equal(calls[0]!.page, 2)
})

test('tenant members, API keys and staff without 2FA are refused before any read; a bad filter too', async () => {
  const { tenants, calls } = setup()
  await assert.rejects(tenants.list({ kind: 'user', id: 'o', tenantId: 't', role: 'owner' }, {}), ForbiddenError)
  await assert.rejects(tenants.list({ kind: 'apiKey', id: 'k', tenantId: 't', scopes: ['agenda:all'] }, {}), ForbiddenError)
  await assert.rejects(tenants.list(staff('soporte', false), {}), TwoFactorRequiredError)
  await assert.rejects(tenants.list(staff('soporte'), { status: 'moroso' }), InvalidTenantFilterError)
  assert.equal(calls.length, 0)
})

test('detail: staff only, checked before the read; an unknown tenant is TenantNotFoundError', async () => {
  const { tenants, details } = setup()
  await assert.rejects(tenants.detail({ kind: 'user', id: 'o', tenantId: 't1', role: 'owner' }, 't1'), ForbiddenError)
  await assert.rejects(tenants.detail(staff('finanzas', false), 't1'), TwoFactorRequiredError)
  assert.deepEqual(details, [])
  await assert.rejects(tenants.detail(staff('soporte'), 'gone'), TenantNotFoundError)
  assert.deepEqual(details, ['gone'])
})
