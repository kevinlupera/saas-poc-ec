import { InvalidPlanError, PlanCodeTakenError, PlanNotFoundError, TenantNotFoundError, validatePlanIdentity, validatePlanTerms, type Plan, type PlanTerms } from '../../domain/plan.ts'
import type { Principal } from '../../domain/principal.ts'
import type { ModuleCatalog } from '../ports/out/module-catalog.ts'
import type { PlanCatalog } from '../ports/out/plan-catalog.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

const reasonOf = (reason: unknown) => {
  const r = typeof reason === 'string' ? reason.trim() : ''
  if (!r || r.length > 500) throw new InvalidPlanError('reason must have 1 to 500 characters')
  return r
}

/**
 * SA-07: plans with a price and limits. Every staff member reads plans; only `platform:plans:manage` changes them,
 * and `platform:tenants:manage` moves a tenant to a plan. A new version never changes a tenant's terms by itself.
 */
export function makePlanUseCases(catalog: PlanCatalog, modules: Pick<ModuleCatalog, 'list'>) {
  // A plan's modules decide what its businesses get (SA-14), and a version cannot be edited: an unknown key would
  // quietly give nothing, so it is refused when the terms are published.
  const checkModules = async (terms: PlanTerms) => {
    const known = new Set((await modules.list()).map((m) => m.key))
    const unknown = terms.modules.filter((m) => !known.has(m))
    if (unknown.length) throw new InvalidPlanError(`modules not in the catalog: ${unknown.join(', ')}`)
    return terms
  }

  return {
    async list(principal: Principal): Promise<Plan[]> {
      authorizePlatformAction(principal, 'platform:tenants:read')
      return catalog.list()
    },

    async create(principal: Principal, input: { code: string; name: string; terms: PlanTerms }): Promise<Plan> {
      authorizePlatformAction(principal, 'platform:plans:manage')
      const identity = validatePlanIdentity(input)
      const created = await catalog.create({ ...identity, terms: await checkModules(validatePlanTerms(input.terms)), actorId: principal.id })
      if (created === 'code_taken') throw new PlanCodeTakenError(`A plan with code ${identity.code} exists`)
      return created
    },

    async publishVersion(principal: Principal, planId: string, input: { name: string; terms: PlanTerms }): Promise<Plan> {
      authorizePlatformAction(principal, 'platform:plans:manage')
      const { name } = validatePlanIdentity({ code: 'unchanged', name: input.name })
      const plan = await catalog.publishVersion(planId, { name, terms: await checkModules(validatePlanTerms(input.terms)), actorId: principal.id })
      if (plan === 'not_found') throw new PlanNotFoundError('Unknown plan')
      return plan
    },

    async migrateSubscribers(principal: Principal, planId: string, input: { reason: string }): Promise<{ migrated: number; version: number }> {
      authorizePlatformAction(principal, 'platform:plans:manage')
      const result = await catalog.migrateSubscribers(planId, { actorId: principal.id, reason: reasonOf(input.reason) })
      if (result === 'not_found') throw new PlanNotFoundError('Unknown plan')
      return result
    },

    async assignPlan(principal: Principal, tenantId: string, input: { planId: string; reason: string }): Promise<void> {
      authorizePlatformAction(principal, 'platform:tenants:manage')
      const result = await catalog.assignPlan(tenantId, input.planId, { actorId: principal.id, reason: reasonOf(input.reason) })
      if (result === 'plan_not_found') throw new PlanNotFoundError('Unknown plan')
      if (result === 'tenant_not_found') throw new TenantNotFoundError('Unknown tenant')
    },
  }
}

export type PlanUseCases = ReturnType<typeof makePlanUseCases>
