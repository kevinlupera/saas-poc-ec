import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeSecretBox, secretsKey } from '../src/adapters/secret-box.ts'

const key = Buffer.alloc(32, 1)

test('a sealed secret opens with the same key, never shows in clear, and differs each time', () => {
  const box = makeSecretBox(key)
  const sealed = box.seal('{"apiKey":"re_live_123"}')
  assert.match(sealed, /^v1\./)
  assert.ok(!sealed.includes('re_live_123'))
  assert.notEqual(box.seal('same'), box.seal('same'))
  assert.equal(box.open(sealed), '{"apiKey":"re_live_123"}')
})

test('a changed value or another key fails to open, instead of giving garbage', () => {
  const box = makeSecretBox(key)
  const sealed = box.seal('secret')
  const parts = sealed.split('.')
  const data = Buffer.from(parts[3]!, 'base64url')
  data[0] = data[0]! ^ 1
  assert.throws(() => box.open([...parts.slice(0, 3), data.toString('base64url')].join('.')))
  assert.throws(() => makeSecretBox(Buffer.alloc(32, 2)).open(sealed))
  assert.throws(() => box.open('plain text'), /Not a sealed value/)
  assert.throws(() => makeSecretBox(Buffer.alloc(16)), /32 bytes/)
})

test('the key: the configured one, or one derived from the auth secret', () => {
  assert.deepEqual(secretsKey(key.toString('base64'), 'x'.repeat(32)), key)
  const derived = secretsKey('', 'x'.repeat(32))
  assert.equal(derived.length, 32)
  assert.deepEqual(secretsKey('', 'x'.repeat(32)), derived)
  assert.notDeepEqual(secretsKey('', 'y'.repeat(32)), derived)
})

test('a fingerprint is stable for the same text, differs by text and by key, and does not contain it', () => {
  const box = makeSecretBox(Buffer.alloc(32, 1))
  assert.equal(box.fingerprint('re_key'), box.fingerprint('re_key'))
  assert.notEqual(box.fingerprint('re_key'), box.fingerprint('re_other'))
  assert.notEqual(box.fingerprint('re_key'), makeSecretBox(Buffer.alloc(32, 2)).fingerprint('re_key'))
  assert.equal(box.fingerprint('re_key').includes('re_key'), false)
})

test('a sealed value with a shortened tag is refused, not checked against fewer bits', () => {
  const box = makeSecretBox(Buffer.alloc(32, 1))
  const [v, iv, tag, data] = box.seal('re_key').split('.')
  const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url')
  assert.throws(() => box.open([v, iv, short, data].join('.')), /Not a sealed value/)
})
