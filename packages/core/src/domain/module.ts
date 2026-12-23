// Modules (SA-14): features that are switched on per plan and per business, so they can be rolled out gradually.
// A screen or a rule asks "is module X on for this business?", never "is this a clinic?" (docs/historias-de-usuario-2.md).

import { MODULE_KEY } from './plan.ts'

/**
 * Where a module stands in its rollout.
 * - `general`: on for businesses whose plan includes it (and for those without a plan yet, which have no limits).
 * - `beta`: on only for businesses given access one by one.
 * - `disabled`: off for everyone, whatever the plan or the access given: the switch to turn a module off fast.
 */
export const MODULE_STAGES = ['general', 'beta', 'disabled'] as const
export type ModuleStage = (typeof MODULE_STAGES)[number]

/** A module of the catalog. */
export interface Module {
  key: string
  name: string
  description: string
  stage: ModuleStage
}

/** A per-business decision on one module, made by staff: on (also for a beta, or outside the plan) or off. */
export interface ModuleOverride {
  enabled: boolean
  reason: string
  /** Who set it: the staff member's email, or their id if the user is gone. */
  actor: string
  at: Date
}

/** Why a module is on or off for one business. */
export type ModuleSource = 'plan' | 'no_plan' | 'not_in_plan' | 'beta' | 'override' | 'disabled'

export interface TenantModule extends Module {
  enabled: boolean
  source: ModuleSource
  override: ModuleOverride | null
}

/** Built-in modules: the ones the code gates. Seeded by the migration; staff can add more to the catalog. */
export const BUILT_IN_MODULES = {
  /** API keys for the business's own integrations (SA-14 gates their creation). */
  apiAccess: 'api-access',
} as const

/**
 * Whether one module is on for one business, and why. `planModules` is null when the business has no plan yet.
 * Order: a disabled module is off for everyone; then the business's own override; then a beta is off; then the plan.
 */
export function resolveModule(module: Module, override: ModuleOverride | null, planModules: readonly string[] | null): Pick<TenantModule, 'enabled' | 'source'> {
  if (module.stage === 'disabled') return { enabled: false, source: 'disabled' }
  if (override) return { enabled: override.enabled, source: 'override' }
  if (module.stage === 'beta') return { enabled: false, source: 'beta' }
  if (planModules === null) return { enabled: true, source: 'no_plan' }
  return planModules.includes(module.key) ? { enabled: true, source: 'plan' } : { enabled: false, source: 'not_in_plan' }
}

export class InvalidModuleError extends Error {
  override readonly name = 'InvalidModuleError'
}
export class ModuleNotFoundError extends Error {
  override readonly name = 'ModuleNotFoundError'
}
export class ModuleKeyTakenError extends Error {
  override readonly name = 'ModuleKeyTakenError'
}

/** A request that needs a module this business does not have on (SA-14). */
export class ModuleDisabledError extends Error {
  override readonly name = 'ModuleDisabledError'
  readonly code = 'module_disabled'
  readonly module: string
  constructor(module: string) {
    super(`The module ${module} is not enabled for this business`)
    this.module = module
  }
}

const text = (value: unknown, field: string, max: number, allowEmpty = false) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if ((!v && !allowEmpty) || v.length > max) throw new InvalidModuleError(`${field} must have ${allowEmpty ? 0 : 1} to ${max} characters`)
  return v
}

/** Checks a module's editable fields. Throws `InvalidModuleError`. */
export function validateModuleFields(input: { name: unknown; description: unknown; stage: unknown }): Omit<Module, 'key'> {
  if (!MODULE_STAGES.includes(input.stage as ModuleStage)) throw new InvalidModuleError(`stage must be one of ${MODULE_STAGES.join(', ')}`)
  return { name: text(input.name, 'name', 100), description: text(input.description, 'description', 500, true), stage: input.stage as ModuleStage }
}

/**
 * A change: only the fields given, each checked like `validateModuleFields`; a missing (undefined) one keeps the stored
 * value, so a form opened before someone else's change (a module disabled meanwhile) does not undo it.
 */
export function validateModuleUpdate(input: { name?: unknown; description?: unknown; stage?: unknown }): Partial<Omit<Module, 'key'>> {
  const out: Partial<Omit<Module, 'key'>> = {}
  if (input.stage !== undefined) {
    if (!MODULE_STAGES.includes(input.stage as ModuleStage)) throw new InvalidModuleError(`stage must be one of ${MODULE_STAGES.join(', ')}`)
    out.stage = input.stage as ModuleStage
  }
  if (input.name !== undefined) out.name = text(input.name, 'name', 100)
  if (input.description !== undefined) out.description = text(input.description, 'description', 500, true)
  if (Object.keys(out).length === 0) throw new InvalidModuleError('nothing to change: give name, description or stage')
  return out
}

/** Checks a new module's key. Throws `InvalidModuleError`. */
export function validateModuleKey(key: unknown): string {
  if (typeof key !== 'string' || !MODULE_KEY.test(key)) throw new InvalidModuleError('key must be 2 to 40 lower case letters, digits and dashes')
  return key
}
