import type { Principal } from '../../domain/principal.ts'
import { ServiceNotFoundError, validateService, validateServiceChange, type Service } from '../../domain/service.ts'
import { TenantSuspendedError } from '../../domain/tenant.ts'
import type { ServiceCatalog } from '../ports/out/service-catalog.ts'
import { authorizeAction } from './authorize-action.ts'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** NA-06: whoever books needs the list; only who changes the business's settings writes it. */
export function makeServiceUseCases(store: ServiceCatalog) {
  return {
    async list(principal: Principal, tenantId: string, options: { includeArchived?: boolean } = {}): Promise<Service[]> {
      // Either agenda scope books (an API key may hold only `agenda:all`), so either one lists.
      authorizeAction(principal, principal.scopes?.includes('agenda:all') ? 'agenda:all' : 'agenda:own', tenantId)
      return await store.list(tenantId, options.includeArchived === true)
    },

    async create(principal: Principal, tenantId: string, input: Record<string, unknown>): Promise<Service> {
      authorizeAction(principal, 'business:settings', tenantId)
      const created = await store.create(tenantId, validateService(input))
      if (created === 'suspended') throw new TenantSuspendedError()
      return created
    },

    /** Also archives and restores (`archived`). */
    async update(principal: Principal, tenantId: string, id: string, input: Record<string, unknown>): Promise<Service> {
      authorizeAction(principal, 'business:settings', tenantId)
      const change = validateServiceChange(input)
      const updated = UUID.test(id) ? await store.update(tenantId, id, change) : 'not_found'
      if (updated === 'not_found') throw new ServiceNotFoundError('Unknown service')
      if (updated === 'suspended') throw new TenantSuspendedError()
      return updated
    },
  }
}

export type ServiceUseCases = ReturnType<typeof makeServiceUseCases>
