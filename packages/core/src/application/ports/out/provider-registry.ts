import type { Provider, ProviderChannel, ProviderInput, ProviderKind } from '../../../domain/provider.ts'

export interface ProviderChange {
  at: Date
  actor: string
  /** What changed, in words: never a secret. */
  summary: string
}

/** A provider as the worker and the test need it: its credentials decrypted. Never leaves the server. */
export interface ProviderWithSecrets {
  id: string
  kind: ProviderKind
  channel: ProviderChannel
  name: string
  settings: Record<string, string>
  secrets: Record<string, string>
  /**
   * Changes whenever the settings or the credentials do. A message pinned to a provider (an uncertain delivery) is
   * pinned to this version too: on another account or server the idempotency key means nothing, so it is not used.
   */
  credentialsVersion: string
}

/**
 * Driven port: the global providers (SA-17). Platform data: callers authorize first. Secrets are encrypted before they
 * are stored (`SecretBox`) and only decrypted for `withSecrets`.
 */
export interface ProviderRegistry {
  list(): Promise<Provider[]>
  create(input: ProviderInput & { secrets: Record<string, string>; actorId: string }): Promise<Provider>
  /**
   * `'secrets_required'` when no new secrets come with a change that `needsNewSecrets` names, asked against the stored
   * kind and settings under the row lock (the use case passes `providerNeedsNewSecrets`).
   */
  update(
    id: string,
    input: ProviderInput & { actorId: string },
    needsNewSecrets: (before: { kind: string; settings: Record<string, string> }) => boolean,
  ): Promise<Provider | 'not_found' | 'secrets_required'>
  history(id: string): Promise<ProviderChange[] | 'not_found'>
  /** `unreadable` when its credentials were sealed with another key and must be entered again. */
  withSecrets(id: string): Promise<ProviderWithSecrets | 'unreadable' | null>
  /**
   * What the sending code uses, decrypted: a channel's enabled providers in order, and the turned-off ones, on standby
   * for messages already pinned to one of them. Providers whose credentials cannot be read are left out of both.
   */
  channelWithSecrets(channel: ProviderChannel): Promise<{ enabled: ProviderWithSecrets[]; disabled: ProviderWithSecrets[] }>
}

/** Driven port: sealing secrets (SA-17). An authenticated cipher, so a changed value fails to open. */
export interface SecretBox {
  seal(plain: string): string
  open(sealed: string): string
  /** A keyed fingerprint of a plain text: equal for equal texts, and reveals nothing of it. */
  fingerprint(plain: string): string
}

/** Driven port: a test send through one provider, to an address or phone number the staff member chose. */
export interface ProviderTester {
  test(provider: ProviderWithSecrets, to: string): Promise<{ ok: true } | { ok: false; error: string }>
}
