import { z } from 'zod'

// Module catalog with flags per plan and per business (SA-14).

export const ModuleStageSchema = z.enum(['general', 'beta', 'disabled'])
export type ModuleStageView = z.infer<typeof ModuleStageSchema>

export const ModuleSchema = z.object({ key: z.string(), name: z.string(), description: z.string(), stage: ModuleStageSchema })
export type ModuleView = z.infer<typeof ModuleSchema>

/** POST /api/platform/modules body. */
export const CreateModuleRequestSchema = z.object({ key: z.string(), name: z.string(), description: z.string().default(''), stage: ModuleStageSchema })
export type CreateModuleRequest = z.infer<typeof CreateModuleRequestSchema>

/** PUT /api/platform/modules/{key} body. A missing description keeps the stored one. */
/** Only the fields that change: a missing one keeps the stored value (so a stale form never undoes another change). */
export const UpdateModuleRequestSchema = z.object({ name: z.string().optional(), description: z.string().optional(), stage: ModuleStageSchema.optional() })
export type UpdateModuleRequest = z.infer<typeof UpdateModuleRequestSchema>

/** Why a module is on or off for one business. */
export const ModuleSourceSchema = z.enum(['plan', 'no_plan', 'not_in_plan', 'beta', 'override', 'disabled'])
export type ModuleSourceView = z.infer<typeof ModuleSourceSchema>

/** One module as it stands for one business (staff view). */
export const TenantModuleSchema = ModuleSchema.extend({
  enabled: z.boolean(),
  source: ModuleSourceSchema,
  override: z.object({ enabled: z.boolean(), reason: z.string(), actor: z.string(), at: z.string() }).nullable(),
})
export type TenantModuleView = z.infer<typeof TenantModuleSchema>

/** PUT /api/platform/tenants/{tenantId}/modules/{key} body: true or false overrides, null follows the plan again. */
export const SetTenantModuleRequestSchema = z.object({ enabled: z.boolean().nullable(), reason: z.string() })
export type SetTenantModuleRequest = z.infer<typeof SetTenantModuleRequestSchema>

/** GET /api/tenants/{tenantId}/modules: the keys of the business's enabled modules, so its panel hides the rest. */
export const EnabledModulesSchema = z.object({ tenantId: z.string(), modules: z.array(z.string()) })
export type EnabledModules = z.infer<typeof EnabledModulesSchema>

/** `data` of the 403 when a request needs a module the business does not have on (Better Auth's own routes send it top level). */
export const ModuleDisabledSchema = z.object({ code: z.literal('module_disabled'), module: z.string(), message: z.string() })
export type ModuleDisabled = z.infer<typeof ModuleDisabledSchema>
