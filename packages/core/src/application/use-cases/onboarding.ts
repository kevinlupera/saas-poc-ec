import { AlreadyOwnerError, BusinessSlugTakenError, TemplateLockedError, validateRegistration, validateTemplateKey } from '../../domain/business.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import { TemplateNotFoundError } from '../../domain/template.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import { ForbiddenError } from '../errors.ts'
import type { BusinessOnboarding, BusinessProfile, BusinessType } from '../ports/out/business-onboarding.ts'
import { authorizeAction } from './authorize-action.ts'

/** A person, or an agent acting for one. An API key belongs to a business, so it can never register another. */
function requirePerson(principal: Principal) {
  if (principal.kind === 'apiKey') throw new ForbiddenError('Only a person registers a business')
}

/** NA-01: an owner registers their business by choosing its type, and can change the type before the first booking. */
export function makeOnboardingUseCases(store: BusinessOnboarding) {
  const profile = async (principal: Principal, tenantId: string): Promise<BusinessProfile> => {
    authorizeAction(principal, 'agenda:own', tenantId)
    const found = await store.profile(tenantId)
    if (!found) throw new TenantNotFoundError('Unknown tenant')
    return found
  }
  return {
    // Async so a refusal is always a rejection, never a synchronous throw.
    async types(principal: Principal): Promise<BusinessType[]> {
      requirePerson(principal)
      return await store.types()
    },

    async register(principal: Principal, input: Record<string, unknown>): Promise<{ tenantId: string }> {
      requirePerson(principal)
      const created = await store.register({ ...validateRegistration(input), userId: principal.id, ...(principal.sessionId ? { sessionId: principal.sessionId } : {}) })
      if (created === 'already_owner') throw new AlreadyOwnerError()
      if (created === 'slug_taken') throw new BusinessSlugTakenError()
      if (created === 'template_not_found') throw new TemplateNotFoundError('Unknown template')
      return created
    },

    /** Any member: every screen needs the business's own words. */
    profile,

    async changeTemplate(principal: Principal, tenantId: string, input: { templateKey: unknown }): Promise<BusinessProfile> {
      authorizeAction(principal, 'business:settings', tenantId)
      const result = await store.changeTemplate(tenantId, validateTemplateKey(input.templateKey))
      if (result === 'tenant_not_found') throw new TenantNotFoundError('Unknown tenant')
      if (result === 'template_not_found') throw new TemplateNotFoundError('Unknown template')
      if (result === 'has_appointments') throw new TemplateLockedError()
      if (result === 'suspended') throw new TenantSuspendedError()
      const found = await store.profile(tenantId)
      if (!found) throw new TenantNotFoundError('Unknown tenant')
      return found
    },
  }
}

export type OnboardingUseCases = ReturnType<typeof makeOnboardingUseCases>
