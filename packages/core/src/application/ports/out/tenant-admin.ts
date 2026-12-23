import type { TenantDetail, TenantListFilter, TenantPage } from '../../../domain/tenant.ts'

/**
 * Driven port: tenants as platform staff see them (organization, plan, status, owner). Platform data, plus counts of a
 * tenant's business rows for the detail (never their content); callers authorize with `authorizePlatformAction` first
 * (the tenant use cases do).
 */
export interface TenantAdmin {
  list(filter: TenantListFilter): Promise<TenantPage>
  /** One tenant with usage, staff, last access and plan history, or `'not_found'`. */
  detail(tenantId: string): Promise<TenantDetail | 'not_found'>
}
