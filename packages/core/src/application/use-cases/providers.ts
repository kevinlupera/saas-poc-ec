import type { Principal } from '../../domain/principal.ts'
import { InvalidProviderError, PROVIDER_KINDS, ProviderNotFoundError, ProviderNotTestableError, providerNeedsNewSecrets, validateProvider, type Provider } from '../../domain/provider.ts'
import type { ProviderChange, ProviderRegistry, ProviderTester } from '../ports/out/provider-registry.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

/**
 * SA-17: global providers. Every staff member reads them (hints only, never a secret); a superadmin
 * (`platform:providers:manage`) adds, changes, orders and tests them.
 */
export function makeProviderUseCases(registry: ProviderRegistry, tester: ProviderTester) {
  return {
    async list(principal: Principal): Promise<Provider[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return registry.list()
    },

    async create(principal: Principal, input: Record<string, unknown>): Promise<Provider> {
      authorizePlatformAction(principal, 'platform:providers:manage')
      const provider = validateProvider(input, 'create')
      return registry.create({ ...provider, secrets: provider.secrets ?? {}, actorId: principal.id })
    },

    async update(principal: Principal, id: string, input: Record<string, unknown>): Promise<Provider> {
      authorizePlatformAction(principal, 'platform:providers:manage')
      const provider = validateProvider(input, 'update')
      const result = await registry.update(id, { ...provider, actorId: principal.id }, (before) => providerNeedsNewSecrets(before, provider))
      if (result === 'not_found') throw new ProviderNotFoundError('Unknown provider')
      if (result === 'secrets_required') throw new InvalidProviderError('secrets are required to change the kind, the SMTP host or port, or the S3 endpoint')
      return result
    },

    async history(principal: Principal, id: string): Promise<ProviderChange[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      const result = await registry.history(id)
      if (result === 'not_found') throw new ProviderNotFoundError('Unknown provider')
      return result
    },

    /** Sends a test through this provider, enabled or not, so it can be checked before it is turned on. */
    async test(principal: Principal, id: string, input: { to: unknown }): Promise<{ ok: true } | { ok: false; error: string }> {
      authorizePlatformAction(principal, 'platform:providers:manage')
      const to = typeof input.to === 'string' ? input.to.trim() : ''
      const provider = await registry.withSecrets(id)
      if (!provider) throw new ProviderNotFoundError('Unknown provider')
      if (provider === 'unreadable') return { ok: false, error: 'The stored credentials cannot be read (the secrets key changed): enter them again' }
      if (!PROVIDER_KINDS[provider.kind].testable) throw new ProviderNotTestableError()
      if (provider.channel === 'email' && (to.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))) throw new InvalidProviderError('to must be an email address')
      // WhatsApp and SMS take the number in international format, as their APIs do.
      if (provider.channel !== 'email' && !/^\+[1-9]\d{7,14}$/.test(to)) throw new InvalidProviderError('to must be a phone number in international format, like +593991234567')
      return tester.test(provider, to)
    },
  }
}

export type ProviderUseCases = ReturnType<typeof makeProviderUseCases>
