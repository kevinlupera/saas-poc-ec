import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ROLES } from './role.ts'
import { InvalidInvitationError, mayManageRole, validateInvitation } from './team.ts'

test('validateInvitation: normalizes the email and keeps the role', () => {
  assert.deepEqual(validateInvitation({ email: '  Ana@Example.COM ', role: 'recepcion' }), { email: 'ana@example.com', role: 'recepcion' })
})

test('validateInvitation: a malformed email or an unknown role is refused naming the field', () => {
  for (const email of [undefined, '', 'ana', 'ana@x', 'a b@x.co', `${'a'.repeat(250)}@x.co`, 5]) {
    assert.throws(() => validateInvitation({ email, role: 'admin' }), (e) => e instanceof InvalidInvitationError && /^email /.test(e.message), String(email))
  }
  for (const role of [undefined, 'member', 'owner,admin', ['admin'], 'superadmin']) {
    assert.throws(() => validateInvitation({ email: 'ana@x.co', role }), (e) => e instanceof InvalidInvitationError && /^role /.test(e.message), String(role))
  }
})

test('mayManageRole: owners manage every role, admins all but owner, nobody else any', () => {
  for (const role of ROLES) {
    assert.equal(mayManageRole('owner', role), true)
    assert.equal(mayManageRole('admin', role), role !== 'owner')
    for (const actor of ['recepcion', 'profesional', 'member', undefined, null]) assert.equal(mayManageRole(actor, role), false)
  }
  // A role stored by something else is no owner's, unless it lists owner among several (Better Auth's format).
  assert.equal(mayManageRole('admin', 'member'), true)
  assert.equal(mayManageRole('admin', 'admin,owner'), false)
})
