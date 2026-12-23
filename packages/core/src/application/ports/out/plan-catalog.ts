import type { Plan, PlanTerms } from '../../../domain/plan.ts'

/**
 * Driven port: the platform's plans and which version each tenant is on. Platform data, not tenant data:
 * callers authorize with `authorizePlatformAction` first (the plan use cases do).
 */
export interface PlanCatalog {
  list(): Promise<Plan[]>
  /** Creates a plan with its first version, or `'code_taken'`. */
  create(input: { code: string; name: string; terms: PlanTerms; actorId: string }): Promise<Plan | 'code_taken'>
  /** Publishes a new version and makes it current. Tenants keep the version they are on. */
  publishVersion(planId: string, input: { name: string; terms: PlanTerms; actorId: string }): Promise<Plan | 'not_found'>
  /** Moves every tenant on an older version of the plan to its current version (returned), with a history row each. */
  migrateSubscribers(planId: string, input: { actorId: string; reason: string }): Promise<{ migrated: number; version: number } | 'not_found'>
  /** Puts a tenant on the current version of a plan, with a history row. */
  assignPlan(tenantId: string, planId: string, input: { actorId: string; reason: string }): Promise<'ok' | 'plan_not_found' | 'tenant_not_found'>
}
