import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidProviderError, providerNeedsNewSecrets, validateProvider } from './provider.ts'

const resend = { kind: 'resend', name: ' Resend ', settings: { from: 'no-reply@citas.test' }, secrets: { apiKey: 're_123456789012' }, priority: 1, enabled: true }

test('a provider: its channel comes from its kind, fields are trimmed, empty optional ones dropped', () => {
  assert.deepEqual(validateProvider(resend, 'create'), { ...resend, channel: 'email', name: 'Resend' })
  const smtp = validateProvider({ kind: 'smtp', name: 'Mailpit', settings: { host: 'localhost', port: 1025, from: 'a@b.test' }, secrets: { user: '', password: '' }, priority: 2, enabled: false }, 'create')
  assert.deepEqual([smtp.channel, smtp.settings, smtp.secrets], ['email', { host: 'localhost', port: '1025', from: 'a@b.test' }, {}])
  assert.equal(validateProvider({ ...resend, kind: 's3', settings: { bucket: 'b', region: 'us-east-1' }, secrets: { accessKeyId: 'a', secretAccessKey: 's' } }, 'create').channel, 'storage')
})

test('required fields, unknown fields, kind, priority and enabled are checked', () => {
  assert.throws(() => validateProvider({ ...resend, kind: 'mailgun' }, 'create'), /kind/)
  assert.throws(() => validateProvider({ ...resend, settings: {} }, 'create'), /settings.from is required/)
  assert.throws(() => validateProvider({ ...resend, secrets: {} }, 'create'), /secrets.apiKey is required/)
  assert.throws(() => validateProvider({ ...resend, secrets: undefined }, 'create'), /secrets must be an object/)
  assert.throws(() => validateProvider({ ...resend, settings: { from: 'a', host: 'x' } }, 'create'), /settings.host is not a field/)
  assert.throws(() => validateProvider({ ...resend, priority: 0 }, 'create'), /priority/)
  assert.throws(() => validateProvider({ ...resend, enabled: 'yes' }, 'create'), /enabled/)
  assert.throws(() => validateProvider({ kind: 'smtp', name: 'x', settings: { host: 'h', port: 'abc', from: 'f' }, secrets: {}, priority: 1, enabled: true }, 'create'), /port/)
  assert.throws(() => validateProvider({ kind: 'smtp', name: 'x', settings: { host: 'h', port: 25, from: 'f' }, secrets: { user: 'u' }, priority: 1, enabled: true }, 'create'), InvalidProviderError)
})

test('an update may leave the secrets out to keep them', () => {
  assert.equal(validateProvider({ ...resend, secrets: undefined }, 'update').secrets, undefined)
  assert.deepEqual(validateProvider(resend, 'update').secrets, { apiKey: 're_123456789012' })
})

test('a key or token with a space or an invisible character is refused; a password may have spaces', () => {
  const resend = { kind: 'resend', name: 'R', priority: 1, enabled: true, settings: { from: 'a@b.test' } }
  assert.throws(() => validateProvider({ ...resend, secrets: { apiKey: 're_123\u200b456' } }, 'create'), /not allowed/)
  assert.throws(() => validateProvider({ ...resend, secrets: { apiKey: 're_123 456' } }, 'create'), /not allowed/)
  assert.equal(validateProvider({ ...resend, secrets: { apiKey: 're_123456' } }, 'create').secrets?.apiKey, 're_123456')
  const smtp = { kind: 'smtp', name: 'S', priority: 1, enabled: true, settings: { host: 'h', port: '25', from: 'a@b.test' } }
  assert.equal(validateProvider({ ...smtp, secrets: { user: 'u', password: 'a b c' } }, 'create').secrets?.password, 'a b c')
  assert.equal(validateProvider({ ...smtp, secrets: { user: ' u ', password: ' abc123 ' } }, 'create').secrets?.password, ' abc123 ')
})

test('credentials are needed again when the kind or where they are sent changes, not for the sender or the name', () => {
  const smtp = { kind: 'smtp' as const, settings: { host: 'smtp.a.test', port: '587', from: 'a@a.test' } }
  assert.equal(providerNeedsNewSecrets(smtp, { ...smtp, settings: { ...smtp.settings, from: 'b@a.test' } }), false)
  assert.equal(providerNeedsNewSecrets(smtp, { ...smtp, settings: { ...smtp.settings, host: 'evil.test' } }), true)
  assert.equal(providerNeedsNewSecrets(smtp, { ...smtp, settings: { ...smtp.settings, port: '2525' } }), true)
  assert.equal(providerNeedsNewSecrets(smtp, { kind: 'resend', settings: { from: 'a@a.test' } }), true)
  const s3 = { kind: 's3' as const, settings: { bucket: 'b', region: 'us-east-1' } }
  assert.equal(providerNeedsNewSecrets(s3, { ...s3, settings: { ...s3.settings, endpoint: 'https://evil.test' } }), true)
  assert.equal(providerNeedsNewSecrets(s3, { ...s3, settings: { ...s3.settings, bucket: 'other' } }), false)
  const resend = { kind: 'resend' as const, settings: { from: 'a@a.test' } }
  assert.equal(providerNeedsNewSecrets(resend, { ...resend, settings: { from: 'b@a.test' } }), false)
})
