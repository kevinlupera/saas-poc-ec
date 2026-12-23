// Global providers (SA-17): the platform's email, WhatsApp, SMS and storage accounts, configured once for every
// business. Credentials are kept encrypted; staff see only a hint of each secret. Per channel, providers have an order:
// the first enabled one is used and, when it fails clearly, the next (a fallback). A fallback can send a message twice
// in one crash case (docs/notification-delivery.md, D7), so staff choose it per channel.

export const PROVIDER_CHANNELS = ['email', 'whatsapp', 'sms', 'storage'] as const
export type ProviderChannel = (typeof PROVIDER_CHANNELS)[number]

interface KindSpec {
  channel: ProviderChannel
  /** Settings kept in clear (addresses, hosts...), required unless listed in `optional`. */
  settings: readonly string[]
  /** Credentials, kept encrypted, required unless listed in `optional`. */
  secrets: readonly string[]
  optional?: readonly string[]
  /**
   * Settings that decide where the credentials are sent (a server of the provider's choosing). Changing one needs the
   * credentials again, or anyone with the console could point them at their own server and read them from a test send.
   */
  destination?: readonly string[]
  /** Whether a test send exists for it (storage has none yet). */
  testable: boolean
}

/** The providers the platform knows how to use, by kind. */
export const PROVIDER_KINDS = {
  resend: { channel: 'email', settings: ['from'], secrets: ['apiKey'], testable: true },
  smtp: { channel: 'email', settings: ['host', 'port', 'from'], secrets: ['user', 'password'], optional: ['user', 'password'], destination: ['host', 'port'], testable: true },
  meta_cloud: { channel: 'whatsapp', settings: ['phoneNumberId'], secrets: ['accessToken'], testable: true },
  twilio: { channel: 'sms', settings: ['accountSid', 'from'], secrets: ['authToken'], testable: true },
  s3: { channel: 'storage', settings: ['bucket', 'region', 'endpoint'], secrets: ['accessKeyId', 'secretAccessKey'], optional: ['endpoint'], destination: ['endpoint'], testable: false },
} as const satisfies Record<string, KindSpec>
export type ProviderKind = keyof typeof PROVIDER_KINDS

export interface ProviderInput {
  kind: ProviderKind
  channel: ProviderChannel
  name: string
  settings: Record<string, string>
  /** Absent on an update that keeps the stored credentials. */
  secrets?: Record<string, string>
  /** Order within the channel, from 1 (used first). */
  priority: number
  enabled: boolean
}

export interface Provider {
  id: string
  kind: ProviderKind
  channel: ProviderChannel
  name: string
  settings: Record<string, string>
  /** For each stored secret, a hint: the last characters of a long key or token, nothing of a password. */
  secretHints: Record<string, string>
  priority: number
  enabled: boolean
  updatedAt: Date
  updatedBy: string
}

export class InvalidProviderError extends Error {
  override readonly name = 'InvalidProviderError'
}
export class ProviderNotFoundError extends Error {
  override readonly name = 'ProviderNotFoundError'
}
/** A provider kind with no test send (storage). */
export class ProviderNotTestableError extends Error {
  override readonly name = 'ProviderNotTestableError'
  readonly code = 'not_testable' as const
  constructor() {
    super('This provider has no test send yet')
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const HEADER_SECRETS = ['apiKey', 'accessToken', 'authToken', 'accessKeyId', 'secretAccessKey']

const fieldsOf = (value: unknown, allowed: readonly string[], required: readonly string[], what: string, max: number, keepAsTyped: readonly string[] = []) => {
  if (!isObject(value)) throw new InvalidProviderError(`${what} must be an object`)
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!allowed.includes(key)) throw new InvalidProviderError(`${what}.${key} is not a field of this provider`)
    if (raw === undefined || raw === null || raw === '') continue
    const v = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? (keepAsTyped.includes(key) ? raw : raw.trim()) : null
    if (v === null || !v || v.length > max) throw new InvalidProviderError(`${what}.${key} must have 1 to ${max} characters`)
    out[key] = v
  }
  for (const key of required) if (!out[key]) throw new InvalidProviderError(`${what}.${key} is required`)
  return out
}

/**
 * Checks a provider. `secrets` is required when creating; on an update it may be left out to keep the stored ones,
 * unless the change needs them again (`providerNeedsNewSecrets`: the kind, or where they are sent, checked by the
 * registry against the stored row). Throws `InvalidProviderError`.
 */
export function validateProvider(input: Record<string, unknown>, mode: 'create' | 'update'): ProviderInput {
  const kind = input.kind as ProviderKind
  if (typeof kind !== 'string' || !Object.hasOwn(PROVIDER_KINDS, kind)) throw new InvalidProviderError(`kind must be one of ${Object.keys(PROVIDER_KINDS).join(', ')}`)
  const spec: KindSpec = PROVIDER_KINDS[kind]
  const optional = spec.optional ?? []
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 80) throw new InvalidProviderError('name must have 1 to 80 characters')
  const priority = input.priority
  if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 1 || priority > 10) throw new InvalidProviderError('priority must be a whole number from 1 to 10')
  if (typeof input.enabled !== 'boolean') throw new InvalidProviderError('enabled must be true or false')
  const settings = fieldsOf(input.settings ?? {}, spec.settings, spec.settings.filter((k) => !optional.includes(k)), 'settings', 300)
  if (kind === 'smtp' && !(/^\d{1,5}$/.test(settings.port ?? '') && Number(settings.port) >= 1 && Number(settings.port) <= 65535)) {
    throw new InvalidProviderError('settings.port must be a port number from 1 to 65535')
  }
  const keepSecrets = mode === 'update' && (input.secrets === undefined || input.secrets === null)
  // A password is stored exactly as typed: a space at either end can be part of it.
  const secrets = keepSecrets ? undefined : fieldsOf(input.secrets, spec.secrets, spec.secrets.filter((k) => !optional.includes(k)), 'secrets', 2000, ['password'])
  if (kind === 'smtp' && secrets && Boolean(secrets.user) !== Boolean(secrets.password)) throw new InvalidProviderError('secrets.user and secrets.password go together')
  // Keys and tokens travel in HTTP headers: printable ASCII with no spaces, so a pasted invisible character is caught here.
  for (const key of HEADER_SECRETS) {
    if (secrets?.[key] !== undefined && !/^[\x21-\x7e]+$/.test(secrets[key]!)) throw new InvalidProviderError(`secrets.${key} has a character that is not allowed (a space or an invisible character?)`)
  }
  return { kind, channel: spec.channel, name, settings, secrets, priority, enabled: input.enabled }
}

/**
 * Whether an update must bring the credentials again: the kind changed, or a setting that decides where the
 * credentials go (`destination`: the SMTP host or port, the S3 endpoint). Keeping them is only for changes that send
 * them to the same place, such as the sender, the name or the priority.
 */
export function providerNeedsNewSecrets(before: { kind: string; settings: Record<string, string> }, after: { kind: ProviderKind; settings: Record<string, string> }): boolean {
  if (before.kind !== after.kind) return true
  const destination: readonly string[] = (PROVIDER_KINDS[after.kind] as KindSpec).destination ?? []
  return destination.some((key) => (before.settings[key] ?? '') !== (after.settings[key] ?? ''))
}
