import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Auth } from '../src/auth.ts'
import { betterAuthIdentity } from '../src/adapters/identity-provider.ts'
import { APIError } from 'better-auth/api'
import { adminEndpointAllowed, enrolledUser, ownRoleChange, roleChangeTarget, staffSessionAllowed } from '../src/adapters/platform-staff.ts'

const staff = { role: 'superadmin', twoFactorEnabled: true }
const staffWithout2fa = { role: 'superadmin', twoFactorEnabled: false }
const member = { role: 'user', twoFactorEnabled: true }

test('staff with 2FA only get a session through the password + second factor flow', () => {
  assert.equal(staffSessionAllowed(staff, '/sign-in/email'), true)
  assert.equal(staffSessionAllowed(staff, '/two-factor/verify-totp'), true)
  assert.equal(staffSessionAllowed(staff, '/two-factor/verify-backup-code'), true)
  // Google (and any other path) would skip the second factor.
  assert.equal(staffSessionAllowed(staff, '/callback/google'), false)
  assert.equal(staffSessionAllowed(staff, '/sign-in/social'), false)
  assert.equal(staffSessionAllowed(staff, '/verify-email'), false)
  // No endpoint context (server-side call): fail closed.
  assert.equal(staffSessionAllowed(staff, undefined), false)
  assert.equal(staffSessionAllowed({ role: 'soporte,user', twoFactorEnabled: true }, '/callback/google'), false)
})

test('everyone else signs in as before', () => {
  assert.equal(staffSessionAllowed(member, '/callback/google'), true)
  assert.equal(staffSessionAllowed({}, '/callback/google'), true)
  // Staff without 2FA get no platform access anyway; they need a session to enroll.
  assert.equal(staffSessionAllowed(staffWithout2fa, '/callback/google'), true)
})

test('admin endpoints need a staff role with a verified second factor', () => {
  assert.equal(adminEndpointAllowed(staff), true)
  assert.equal(adminEndpointAllowed({ role: 'soporte', twoFactorEnabled: true }), true)
  assert.equal(adminEndpointAllowed(staffWithout2fa), false)
  assert.equal(adminEndpointAllowed(member), false)
  assert.equal(adminEndpointAllowed(undefined), false)
})

const fakeAuth = (user: Record<string, unknown>) =>
  ({
    api: {
      getSession: async () => ({ session: { activeOrganizationId: null }, user: { id: 'u1', ...user } }),
      getActiveMember: async () => null,
      verifyApiKey: async () => ({ valid: false }),
    },
  }) as unknown as Auth

test('session principal carries the platform role only with 2FA', async () => {
  const resolve = (user: Record<string, unknown>) => betterAuthIdentity(fakeAuth(user)).resolve(new Headers())
  assert.deepEqual(await resolve(staff), { kind: 'user', id: 'u1', tenantId: undefined, role: undefined, platformRole: 'superadmin' })
  assert.deepEqual(await resolve(staffWithout2fa), { kind: 'user', id: 'u1', tenantId: undefined, role: undefined, twoFactorRequired: true })
  assert.deepEqual(await resolve(member), { kind: 'user', id: 'u1', tenantId: undefined, role: undefined })
})

test('a role change signs out only the user it actually changed', () => {
  assert.equal(roleChangeTarget('/admin/set-role', {}, { user: { id: 'victim' } }), 'victim')
  // update-user can write the role too (superadmin holds set-role): same rule.
  assert.equal(roleChangeTarget('/admin/update-user', { userId: 'victim', data: { role: 'soporte' } }, { id: 'victim', role: 'soporte' }), 'victim')
  // Other profile edits sign nobody out.
  assert.equal(roleChangeTarget('/admin/update-user', { userId: 'victim', data: { name: 'New' } }, { id: 'victim' }), undefined)
  // Failed calls (403 for soporte, 400 unknown role, 404): Better Auth still runs after-hooks,
  // with the error as the returned value. Nobody is signed out.
  assert.equal(roleChangeTarget('/admin/set-role', {}, new APIError('FORBIDDEN')), undefined)
  assert.equal(roleChangeTarget('/admin/update-user', { data: { role: 'soporte' } }, new APIError('FORBIDDEN')), undefined)
  assert.equal(roleChangeTarget('/admin/set-role', {}, undefined), undefined)
  assert.equal(roleChangeTarget('/admin/ban-user', {}, { user: { id: 'victim' } }), undefined)
})

test('completing 2FA enrollment signs out every earlier session of that user', () => {
  // Sessions opened before enrollment never passed a second factor; the flag alone would make them staff.
  assert.equal(enrolledUser('/two-factor/verify-totp', { id: 'u1', twoFactorEnabled: true }), 'u1')
  assert.equal(enrolledUser('/two-factor/verify-otp', { id: 'u1', twoFactorEnabled: true }), 'u1')
  // Disabling 2FA, or a user update anywhere else (profile, admin), signs nobody out.
  assert.equal(enrolledUser('/two-factor/disable', { id: 'u1', twoFactorEnabled: false }), undefined)
  assert.equal(enrolledUser('/update-user', { id: 'u1', twoFactorEnabled: true }), undefined)
  assert.equal(enrolledUser(undefined, { id: 'u1', twoFactorEnabled: true }), undefined)
  assert.equal(enrolledUser('/two-factor/verify-totp', null), undefined)
})

test('nobody changes their own role (the platform could lose its last superadmin)', () => {
  assert.equal(ownRoleChange('/admin/set-role', { userId: 'me', role: 'user' }, 'me'), true)
  assert.equal(ownRoleChange('/admin/update-user', { userId: 'me', data: { role: 'soporte' } }, 'me'), true)
  assert.equal(ownRoleChange('/admin/set-role', { userId: 'other', role: 'user' }, 'me'), false)
  assert.equal(ownRoleChange('/admin/update-user', { userId: 'me', data: { name: 'New' } }, 'me'), false)
  assert.equal(ownRoleChange('/admin/update-user', { userId: 'me', data: null }, 'me'), false)
  assert.equal(ownRoleChange('/admin/ban-user', { userId: 'me' }, 'me'), false)
  assert.equal(ownRoleChange('/admin/set-role', null, 'me'), false)
})
