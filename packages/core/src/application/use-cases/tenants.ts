import type { Principal } from '../../domain/principal.ts'
import { parseTenantListFilter, type TenantPage } from '../../domain/tenant.ts'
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
  }
}

export type TenantUseCases = ReturnType<typeof makeTenantUseCases>
