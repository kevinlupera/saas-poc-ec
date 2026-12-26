import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DeliveryUncertainError } from '@saas/core'
import { createAuth } from '../src/auth.ts'
import { makeTeamInvitationMailer, teamInvitationEmail } from '../src/adapters/team-invitations.ts'

const input = { to: 'ana@example.test', businessName: 'Uñas <Sol>', role: 'recepcion' as const, invitationId: 'inv-1' }

test('the email names the business and the role, and links to the page with the id in the fragment', () => {
  const mail = teamInvitationEmail(input, 'https://web')
  assert.equal(mail.to, 'ana@example.test')
  assert.match(mail.subject, /Uñas <Sol>/)
  assert.match(mail.text, /rol de recepción.*7 días/)
  assert.ok(mail.text.includes('https://web/negocio#invitacion=inv-1'))
  assert.match(mail.html, /Uñas &lt;Sol&gt;/)
  assert.doesNotMatch(mail.html, /<Sol>/)
})

test('a business name cannot fill the email: one line, 80 characters', () => {
  const mail = teamInvitationEmail({ ...input, businessName: `Gana\n\ndinero ${'x'.repeat(500)}` }, 'https://web')
  assert.match(mail.subject, /equipo de Gana dinero x{68}… en/)
})

test('sent, failed or uncertain is answered, never thrown; the log has neither the link nor the recipient', async () => {
  const lines: string[] = []
  const original = console.error
  console.error = (line: string) => void lines.push(line)
  try {
    const send = (error?: Error) => makeTeamInvitationMailer({ webOrigin: 'https://web', sendEmail: async () => { if (error) throw error } }).send(input)
    assert.deepEqual([await send(), await send(new Error('to ana@example.test inv-1')), await send(new DeliveryUncertainError('timeout'))], ['sent', 'failed', 'uncertain'])
  } finally {
    console.error = original
  }
  assert.equal(lines.length, 2)
  assert.doesNotMatch(lines.join(), /ana@|inv-1/)
})

test("Better Auth's team endpoints are closed, reads included; only the ones the app needs answer", async () => {
  const auth = createAuth({
    db: {} as never,
    secret: 'x'.repeat(32),
    baseURL: 'http://localhost:3001',
    trustedOrigins: ['http://localhost:3000'],
    webOrigin: 'http://localhost:3000',
    mcpResource: 'http://localhost:3001/mcp',
    clientIpHeader: 'x-forwarded-for',
    sendEmail: async () => {},
  })
  const paths = Object.values(auth.api).flatMap((e) => (e as { path?: string }).path ?? []).filter((p) => p.startsWith('/organization/'))
  const closed: string[] = []
  for (const path of new Set(paths)) {
    await (auth.options.hooks.before as (ctx: unknown) => Promise<unknown>)({ path, headers: new Headers(), body: {}, context: {} }).catch((e: { status?: string }) => {
      assert.equal(e.status, 'NOT_FOUND', `${path}: ${String(e)}`)
      closed.push(path.replace('/organization/', ''))
    })
  }
  for (const path of ['list-members', 'get-full-organization', 'get-active-member-role', 'list-invitations', 'list-user-invitations', 'get-invitation', 'invite-member', 'accept-invitation', 'reject-invitation', 'cancel-invitation', 'remove-member', 'update-member-role', 'leave']) assert.ok(closed.includes(path), path)
  assert.deepEqual([...new Set(paths)].map((p) => p.replace('/organization/', '')).filter((p) => !closed.includes(p)).sort(), ['check-slug', 'create', 'delete', 'get-active-member', 'list', 'set-active', 'update'])
})
