import type { Module, ModuleOverride } from '../../../domain/module.ts'

/** What decides a business's modules: the catalog, its overrides and its plan's modules (null: no plan yet). */
export interface TenantModuleInputs {
  modules: Module[]
  overrides: Map<string, ModuleOverride>
  planModules: string[] | null
}

/**
 * Driven port: the module catalog (SA-14) and per-business overrides. Platform data: callers authorize first (the
 * module use cases do).
 */
export interface ModuleCatalog {
  /** Every module, by key. */
  list(): Promise<Module[]>
  create(module: Module & { actorId: string }): Promise<Module | 'key_taken'>
  /** A missing description keeps the stored one. */
  update(key: string, fields: Omit<Module, 'key' | 'description'> & { description?: string; actorId: string }): Promise<Module | 'not_found'>
  /** The inputs for one business, or `'tenant_not_found'`. */
  forTenant(tenantId: string): Promise<TenantModuleInputs | 'tenant_not_found'>
  /**
   * Sets (`enabled` true or false) or removes (`null`: back to what the stage and plan say) a business's override of
   * one module, with an audit row.
   */
  setOverride(tenantId: string, key: string, input: { enabled: boolean | null; actorId: string; reason: string }): Promise<'ok' | 'module_not_found' | 'tenant_not_found'>
}
