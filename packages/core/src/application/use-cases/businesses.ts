import { BusinessSlugTakenError, OwnerNotFoundError, OwnerUnverifiedError, validateNewBusiness } from '../../domain/business.ts'
import { PlanNotFoundError, TenantNotFoundError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import { TemplateNotFoundError } from '../../domain/template.ts'
import type { BusinessProvisioning, OwnerEmailResult, OwnerInvitations } from '../ports/out/business-provisioning.ts'
import type { TrialStore } from '../ports/out/trial-store.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

const DAY = 86_400_000

/**
 * SA-05: assisted business creation, by a superadmin (`platform:tenants:manage`). The business starts from a
 * template's current version and on a plan (or that plan as its trial, for the policy's days); its owner is invited
 * by email. Inviting again is for an email that did not arrive.
 */
export function makeBusinessUseCases(store: BusinessProvisioning, invitations: OwnerInvitations, trials: Pick<TrialStore, 'getPolicy'>) {
  return {
    async create(principal: Principal, input: Record<string, unknown>, now = new Date()): Promise<{ tenantId: string; ownerEmail: string; ownerHasPassword: boolean; email: OwnerEmailResult }> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const business = validateNewBusiness(input)
      const trialEndsAt = business.trial ? new Date(now.getTime() + (await trials.getPolicy()).days * DAY) : null
      const created = await store.create({ ...business, actorId: principal.id, trialEndsAt })
      if (created === 'slug_taken') throw new BusinessSlugTakenError()
      if (created === 'plan_not_found') throw new PlanNotFoundError('Unknown plan')
      if (created === 'template_not_found') throw new TemplateNotFoundError('Unknown template')
      if (created === 'owner_unverified') throw new OwnerUnverifiedError()
      // The business stands even when the email fails: `email` tells staff what became of it.
      const email = await invitations.invite({ owner: created.owner, businessName: business.name, justCreated: true })
      return { tenantId: created.tenantId, ownerEmail: created.owner.email, ownerHasPassword: created.owner.hasPassword, email }
    },

    async resendInvitation(principal: Principal, tenantId: string): Promise<{ ownerEmail: string; ownerHasPassword: boolean; email: OwnerEmailResult }> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const found = await store.firstOwner(tenantId)
      if (found === 'tenant_not_found') throw new TenantNotFoundError('Unknown tenant')
      if (!found.owner) throw new OwnerNotFoundError('The business has no owner')
      // The owner may have created the business themselves: this email does not say staff created it.
      const email = await invitations.invite({ owner: found.owner, businessName: found.businessName, justCreated: false })
      return { ownerEmail: found.owner.email, ownerHasPassword: found.owner.hasPassword, email }
    },
  }
}

export type BusinessUseCases = ReturnType<typeof makeBusinessUseCases>
