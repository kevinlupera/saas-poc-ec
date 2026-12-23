import {
  InvalidModuleError,
  ModuleDisabledError,
  ModuleKeyTakenError,
  ModuleNotFoundError,
  resolveModule,
  validateModuleFields,
  validateModuleKey,
  validateModuleUpdate,
  type Module,
  type TenantModule,
} from '../../domain/module.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import type { ModuleCatalog, TenantModuleInputs } from '../ports/out/module-catalog.ts'
import { authorizeAction } from './authorize-action.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

const reasonOf = (reason: unknown) => {
  const r = typeof reason === 'string' ? reason.trim() : ''
  if (!r || r.length > 500) throw new InvalidModuleError('reason must have 1 to 500 characters')
  return r
}

const resolveAll = (inputs: TenantModuleInputs): TenantModule[] =>
  inputs.modules.map((m) => {
    const override = inputs.overrides.get(m.key) ?? null
    return { ...m, ...resolveModule(m, override, inputs.planModules), override }
  })

/**
 * SA-14: the module catalog with flags per plan and per business. Every staff member reads it; only
 * `platform:modules:manage` changes the catalog, and `platform:tenants:manage` turns a module on or off for one
 * business (beta access included). A business reads its own enabled modules, so its panel hides what is off.
 */
export function makeModuleUseCases(catalog: ModuleCatalog) {
  const inputsOf = async (tenantId: string) => {
    const inputs = await catalog.forTenant(tenantId)
    if (inputs === 'tenant_not_found') throw new TenantNotFoundError('Unknown tenant')
    return inputs
  }

  return {
    async list(principal: Principal): Promise<Module[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return catalog.list()
    },

    async create(principal: Principal, input: { key: unknown; name: unknown; description: unknown; stage: unknown }): Promise<Module> {
      authorizePlatformAction(principal, 'platform:modules:manage')
      const key = validateModuleKey(input.key)
      const created = await catalog.create({ key, ...validateModuleFields(input), actorId: principal.id })
      if (created === 'key_taken') throw new ModuleKeyTakenError(`A module with key ${key} exists`)
      return created
    },

    /** Only the fields given change; a missing one keeps the stored value. */
    async update(principal: Principal, key: string, input: { name?: unknown; description?: unknown; stage?: unknown }): Promise<Module> {
      authorizePlatformAction(principal, 'platform:modules:manage')
      const updated = await catalog.update(key, { ...validateModuleUpdate(input), actorId: principal.id })
      if (updated === 'not_found') throw new ModuleNotFoundError('Unknown module')
      return updated
    },

    /** Staff view of one business: every module, whether it is on and why. */
    async forTenant(principal: Principal, tenantId: string): Promise<TenantModule[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return resolveAll(await inputsOf(tenantId))
    },

    async setForTenant(principal: Principal, tenantId: string, key: string, input: { enabled: unknown; reason: unknown }): Promise<TenantModule[]> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const enabled = input.enabled === true ? true : input.enabled === false ? false : input.enabled === null ? null : undefined
      if (enabled === undefined) throw new InvalidModuleError('enabled must be true, false, or null to follow the plan')
      const result = await catalog.setOverride(tenantId, key, { enabled, actorId: principal.id, reason: reasonOf(input.reason) })
      if (result === 'module_not_found') throw new ModuleNotFoundError('Unknown module')
      if (result === 'tenant_not_found') throw new TenantNotFoundError('Unknown tenant')
      return resolveAll(await inputsOf(tenantId))
    },

    /** The business's own view: keys of its enabled modules. Any member (`agenda:own`). */
    async enabledKeys(principal: Principal, tenantId: string): Promise<string[]> {
      authorizeAction(principal, 'agenda:own', tenantId)
      return resolveAll(await inputsOf(tenantId))
        .filter((m) => m.enabled)
        .map((m) => m.key)
    },

    /** Throws `ModuleDisabledError` unless the module is on for the business. Callers authorize the request first. */
    async requireEnabled(tenantId: string, key: string): Promise<void> {
      const inputs = await catalog.forTenant(tenantId)
      const module = inputs === 'tenant_not_found' ? undefined : inputs.modules.find((m) => m.key === key)
      if (!module || inputs === 'tenant_not_found' || !resolveModule(module, inputs.overrides.get(key) ?? null, inputs.planModules).enabled) {
        throw new ModuleDisabledError(key)
      }
    },
  }
}

export type ModuleUseCases = ReturnType<typeof makeModuleUseCases>
