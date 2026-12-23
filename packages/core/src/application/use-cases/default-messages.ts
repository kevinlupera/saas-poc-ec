import { validateDefaultMessage } from '../../domain/message.ts'
import type { Principal } from '../../domain/principal.ts'
import type { DefaultMessages, StoredDefaultMessage } from '../ports/out/default-messages.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

/**
 * SA-15: the platform's default messages in Spanish and English. Every staff member reads them; only
 * `platform:messages:manage` (superadmin) changes them. A change reaches every business that has not worded that
 * message itself or through its template, so each one is audited.
 */
export function makeDefaultMessageUseCases(messages: DefaultMessages) {
  return {
    async list(principal: Principal): Promise<StoredDefaultMessage[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return messages.list()
    },

    async update(principal: Principal, input: { kind: unknown; locale: unknown; subject: unknown; body: unknown }): Promise<StoredDefaultMessage> {
      authorizePlatformAction(principal, 'platform:messages:manage')
      return messages.update({ ...validateDefaultMessage(input), actorId: principal.id })
    },

    async history(principal: Principal, input: { kind: unknown; locale: unknown }) {
      authorizePlatformAction(principal, 'platform:tenants:read')
      const { kind, locale } = validateDefaultMessage({ ...input, subject: 'x', body: 'x' })
      return messages.history(kind, locale)
    },
  }
}

export type DefaultMessageUseCases = ReturnType<typeof makeDefaultMessageUseCases>
