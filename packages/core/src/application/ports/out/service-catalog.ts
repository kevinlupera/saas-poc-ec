import type { NewService, Service, ServiceChange } from '../../../domain/service.ts'

/** Driven port: the services of one business (NA-06). Callers authorize and validate first. */
export interface ServiceCatalog {
  /** Sorted by name. */
  list(tenantId: string, includeArchived: boolean): Promise<Service[]>
  create(tenantId: string, service: NewService): Promise<Service | 'suspended'>
  /** Changes only the fields given. Another tenant's service is `'not_found'`. Booked appointments are never touched. */
  update(tenantId: string, id: string, change: ServiceChange): Promise<Service | 'not_found' | 'suspended'>
}
