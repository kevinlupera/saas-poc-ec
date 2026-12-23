import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'

/**
 * Seals secrets for storage (SA-17): AES-256-GCM with a random 96-bit IV, as `v1.<iv>.<tag>.<data>` (base64url). The
 * tag authenticates: a changed or swapped value fails to open instead of decrypting to garbage.
 */
export function makeSecretBox(key: Buffer) {
  if (key.length !== 32) throw new Error('The secrets key must be 32 bytes')
  return {
    seal(plain: string) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return ['v1', iv, cipher.getAuthTag(), data].map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join('.')
    },
    /** A keyed fingerprint (HMAC-SHA256, hex): the same plain text gives the same value, without revealing it. */
    fingerprint(plain: string) {
      return createHmac('sha256', key).update(plain, 'utf8').digest('hex')
    },
    open(sealed: string) {
      const [version, iv, tag, data] = sealed.split('.')
      if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('Not a sealed value')
      const ivBytes = Buffer.from(iv, 'base64url')
      const tagBytes = Buffer.from(tag, 'base64url')
      // Exactly what seal writes: a shorter tag would be far easier to forge.
      if (ivBytes.length !== 12 || tagBytes.length !== 16) throw new Error('Not a sealed value')
      const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: 16 })
      decipher.setAuthTag(tagBytes)
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
    },
  }
}

/**
 * The key: `NITRO_PROVIDER_SECRETS_KEY` (32 bytes, base64), required in production. Elsewhere, when it is unset, one
 * derived from the auth secret (HKDF), so local development needs no extra setting.
 */
export function secretsKey(configured: string, authSecret: string): Buffer {
  if (configured) return Buffer.from(configured, 'base64')
  return Buffer.from(hkdfSync('sha256', authSecret, 'citas-saas', 'platform-provider-secrets', 32))
}
