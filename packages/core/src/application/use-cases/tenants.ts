import type { Principal } from '../../domain/principal.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import { parseReason, parseTenantListFilter, TenantStatusConflictError, type TenantDetail, type TenantPage } from '../../domain/tenant.ts'
import type { TenantAdmin } from '../ports/out/tenant-admin.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

/** SA-01 onward: platform staff work with tenants. Every staff role reads; changes need more (per use case). */
export function makeTenantUseCases(tenants: TenantAdmin) {
  return {
    /** SA-01: list with filters (status, plan, vertical), search (name, slug, owner email) and pages. */
    async list(principal: Principal, input: Record<string, unknown>): Promise<TenantPage> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return tenants.list(parseTenantListFilter(input))
    },

    /** SA-02: one tenant's usage against its plan, staff, last access and plan history. Every staff role. */
    async detail(principal: Principal, tenantId: string): Promise<TenantDetail> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      const detail = await tenants.detail(tenantId)
      if (detail === 'not_found') throw new TenantNotFoundError('Unknown tenant')
      return detail
    },

    /** SA-03: suspends a tenant (non-payment, abuse). Superadmin. Its panel turns read-only; nothing is deleted. */
    async suspend(principal: Principal, tenantId: string, input: { reason: unknown }): Promise<void> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const result = await tenants.suspend(tenantId, { actorId: principal.id, reason: parseReason(input.reason) })
      if (result === 'not_found') throw new TenantNotFoundError('Unknown tenant')
      if (result === 'already_suspended') throw new TenantStatusConflictError(result)
    },

    /** SA-03: lifts a suspension. Superadmin. */
    async reactivate(principal: Principal, tenantId: string, input: { reason: unknown }): Promise<void> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const result = await tenants.reactivate(tenantId, { actorId: principal.id, reason: parseReason(input.reason) })
      if (result === 'not_found') throw new TenantNotFoundError('Unknown tenant')
      if (result === 'not_suspended') throw new TenantStatusConflictError(result)
    },
  }
}

export type TenantUseCases = ReturnType<typeof makeTenantUseCases>
