import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DeliveryUncertainError } from '@saas/core'
import { makeOwnerInvitations, ownerAccessEmail, ownerInvitationEmail } from '../src/adapters/owner-invitations.ts'

const owner = { userId: 'u1', email: 'ana@example.test', hasPassword: false }

test('the first email says staff created the business; one sent again only says who owns it', () => {
  assert.match(ownerInvitationEmail('a@x.test', 'Ana <B>', 'https://l', true).text, /^Creamos Ana <B>/)
  assert.match(ownerInvitationEmail('a@x.test', 'Ana <B>', 'https://l', true).html, /Ana &lt;B&gt;/)
  assert.doesNotMatch(ownerInvitationEmail('a@x.test', 'Ana', 'https://l', false).text, /Creamos/)
  assert.doesNotMatch(ownerAccessEmail('a@x.test', 'Ana', 'https://web', false).text, /Creamos/)
  assert.match(ownerAccessEmail('a@x.test', 'Ana', 'https://web', false).text, /https:\/\/web\/login/)
})

test('an owner without a password gets a 7-day reset link to the web page; one with a password, the sign-in page', async () => {
  const sent: { to: string; text: string }[] = []
  const stored: { value: string; identifier: string; expiresAt: Date }[] = []
  const revoked: string[] = []
  const now = new Date('2026-12-01T00:00:00Z')
  const auth = { $context: Promise.resolve({ baseURL: 'https://api/api/auth', internalAdapter: { createVerificationValue: async (v: (typeof stored)[number]) => void stored.push(v) } }) }
  const invitations = makeOwnerInvitations(auth, { sendEmail: async (m) => void sent.push(m), webOrigin: 'https://web', revokeEarlierLinks: async (id) => void revoked.push(id), now: () => now })
  assert.equal(await invitations.invite({ owner, businessName: 'Ana', justCreated: true }), 'sent')
  const token = stored[0]!.identifier.replace('reset-password:', '')
  assert.deepEqual([stored[0]!.value, stored[0]!.expiresAt.toISOString(), revoked], ['u1', '2026-12-08T00:00:00.000Z', ['u1']])
  assert.ok(sent[0]!.text.includes(`https://api/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent('https://web/restablecer-contrasena')}`))
  assert.equal(await invitations.invite({ owner: { ...owner, hasPassword: true }, businessName: 'Ana', justCreated: false }), 'sent')
  assert.equal(stored.length, 1)
  assert.match(sent[1]!.text, /https:\/\/web\/login/)
})

test('a failure while making the link or sending is logged and answered, never thrown: the business already exists', async () => {
  const errors: string[] = []
  const results: string[] = []
  const original = console.error
  console.error = (line: string) => void errors.push(line)
  try {
    const broken = { $context: Promise.resolve({ baseURL: 'x', internalAdapter: { createVerificationValue: async () => Promise.reject(new Error('db down')) } }) }
    results.push(await makeOwnerInvitations(broken, { sendEmail: async () => {}, webOrigin: 'w', revokeEarlierLinks: async () => {} }).invite({ owner, businessName: 'Ana', justCreated: true }))
    const ok = { $context: Promise.resolve({ baseURL: 'x', internalAdapter: { createVerificationValue: async () => {} } }) }
    const failing = makeOwnerInvitations(ok, { sendEmail: async () => Promise.reject(new Error('smtp down')), webOrigin: 'w', revokeEarlierLinks: async () => {} })
    results.push(await failing.invite({ owner, businessName: 'Ana', justCreated: true }))
    results.push(await failing.invite({ owner: { ...owner, hasPassword: true }, businessName: 'Ana', justCreated: false }))
    // A send the mail service did not confirm may still arrive: uncertain, not failed.
    const unconfirmed = makeOwnerInvitations(ok, { sendEmail: async () => Promise.reject(new DeliveryUncertainError('timeout')), webOrigin: 'w', revokeEarlierLinks: async () => {} })
    results.push(await unconfirmed.invite({ owner, businessName: 'Ana', justCreated: true }))
  } finally {
    console.error = original
  }
  assert.deepEqual(results, ['failed', 'failed', 'failed', 'uncertain'])
  assert.equal(errors.length, 4)
  assert.ok(errors.every((e) => !e.includes('ana@example.test')))
})
