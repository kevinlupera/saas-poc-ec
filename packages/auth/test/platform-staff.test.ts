import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Auth } from '../src/auth.ts'
import { betterAuthIdentity } from '../src/adapters/identity-provider.ts'
import { APIError } from 'better-auth/api'
import { adminEndpointAllowed, enrolledUser, isStaffUser, ownRoleChange, roleChangeTarget, signedInUser, staffSessionAllowed, twoFactorFlagWrite } from '../src/adapters/platform-staff.ts'

const staff = { role: 'superadmin', twoFactorEnabled: true }
const staffWithout2fa = { role: 'superadmin', twoFactorEnabled: false }
const member = { role: 'user', twoFactorEnabled: true }

test('staff with 2FA only get a session through the password + second factor flow', () => {
  assert.equal(staffSessionAllowed(staff, '/sign-in/email'), true)
  assert.equal(staffSessionAllowed(staff, '/two-factor/verify-totp'), true)
  assert.equal(staffSessionAllowed(staff, '/two-factor/verify-backup-code'), true)
  // A password change that signs out the other sessions replaces the caller's own, which passed 2FA.
  assert.equal(staffSessionAllowed(staff, '/change-password'), true)
  // Google (and any other path) would skip the second factor.
  assert.equal(staffSessionAllowed(staff, '/callback/google'), false)
  assert.equal(staffSessionAllowed(staff, '/sign-in/social'), false)
  assert.equal(staffSessionAllowed(staff, '/verify-email'), false)
  // No endpoint context (server-side call): fail closed.
  assert.equal(staffSessionAllowed(staff, undefined), false)
  // No endpoint context means no user lookup either: unknown user, fail closed.
  assert.equal(staffSessionAllowed(undefined, undefined), false)
  assert.equal(staffSessionAllowed(null, '/sign-in/email'), false)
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
  // Better Auth coerces the id to a string (`z.coerce.string()`): a list holding the own id is the own id.
  assert.equal(ownRoleChange('/admin/set-role', { userId: ['me'], role: 'user' }, 'me'), true)
  assert.equal(ownRoleChange('/admin/update-user', { userId: ['me'], data: { role: 'user' } }, 'me'), true)
})

test('admin endpoints cannot write the 2FA flag (it would skip or undo TOTP enrollment)', () => {
  assert.equal(twoFactorFlagWrite('/admin/update-user', { userId: 'u', data: { twoFactorEnabled: true } }), true)
  assert.equal(twoFactorFlagWrite('/admin/update-user', { userId: 'u', data: { twoFactorEnabled: false } }), true)
  assert.equal(twoFactorFlagWrite('/admin/create-user', { email: 'a@b.co', data: { twoFactorEnabled: true } }), true)
  assert.equal(twoFactorFlagWrite('/admin/update-user', { userId: 'u', data: { name: 'New' } }), false)
  assert.equal(twoFactorFlagWrite('/admin/update-user', { userId: 'u', data: null }), false)
  assert.equal(twoFactorFlagWrite('/admin/create-user', { email: 'a@b.co' }), false)
  assert.equal(twoFactorFlagWrite('/update-user', { twoFactorEnabled: true }), false)
})

test('staff never keep a trusted device: a successful second factor names whose devices to forget', () => {
  // Who may have stored or renewed a trusted device; the hook reads that user again before deciding.
  assert.equal(signedInUser('/two-factor/verify-totp', { token: 't', user: { id: 's1', ...staff } }), 's1')
  assert.equal(signedInUser('/two-factor/verify-backup-code', { user: { id: 's1', ...staff } }), 's1')
  assert.equal(signedInUser('/two-factor/verify-otp', { user: { id: 'u1', ...member } }), 'u1')
  // A trusted device renews itself on the credential sign-in.
  assert.equal(signedInUser('/sign-in/email', { token: 't', user: { id: 's1', ...staff } }), 's1')
  assert.equal(signedInUser('/sign-in/email', { twoFactorRedirect: true }), undefined)
  assert.equal(signedInUser('/two-factor/verify-totp', new APIError('UNAUTHORIZED')), undefined)
  assert.equal(signedInUser('/two-factor/enable', { user: { id: 's1', ...staff } }), undefined)
  // Staff by the fresh read, 2FA or not (enrollment may still read false); tenant users keep "trust this device".
  assert.equal(isStaffUser(staff), true)
  assert.equal(isStaffUser(staffWithout2fa), true)
  assert.equal(isStaffUser({ role: 'soporte', twoFactorEnabled: true }), true)
  assert.equal(isStaffUser(member), false)
  assert.equal(isStaffUser(null), false)
})
