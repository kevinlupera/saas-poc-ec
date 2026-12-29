import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.ts'

/** Small pool: serverless instances multiply it. Point the URL at Neon's pooled (`-pooler`) host. */
export function createDb(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 1 })
  return drizzle(pool, { schema })
}

export type Db = ReturnType<typeof createDb>
export { schema }

/** Role of `userId` in tenant (organization) `tenantId`, or undefined when not a member. */
export async function findMemberRole(db: Db, userId: string, tenantId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ role: schema.member.role })
    .from(schema.member)
    .where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, tenantId)))
    .limit(1)
  return row?.role
}

/** First tenant (organization) the user belongs to; used as the default active tenant at sign-in. */
export async function findFirstTenantId(db: Db, userId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ id: schema.member.organizationId })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(schema.member.createdAt)
    .limit(1)
  return row?.id
}

export { withTenant, type Tx } from './tenant.ts'
export { tenantRlsSql } from './rls.ts'
export { deleteUnusedDynamicClients, markDynamicClient } from './oauth-clients.ts'
export {
  makeBookingRepository,
  HOLD_EXPIRY_ACTOR,
  HOLD_EXPIRY_REASON,
  type BookingRepositoryAdapter,
  type BookingContextResult,
  type NewAppointmentRow,
  type BookedAppointmentRow,
} from './booking-repository.ts'
export { makeAppointmentRepository, type AppointmentRepositoryAdapter, type AppointmentStatusChangeRow } from './appointment-repository.ts'
export { createNotificationQueue, createTenantDirectory } from './notification-queue.ts'
export { makeServiceRepository, type NewServiceRow, type ServiceRepositoryAdapter, type ServiceRow } from './service-repository.ts'
export { makeTeamRepository, type TeamRepositoryAdapter, type TeamRole } from './team-repository.ts'
export { makeScheduleRepository, type ScheduleBlockRow, type ScheduleRepositoryAdapter, type ScheduleRow } from './schedule-repository.ts'
export { makeProviderRegistry, type ProviderInputRow, type ProviderRegistryAdapter } from './provider-registry.ts'
export { makeSubscriptionPayments, type NewPaymentRow, type StoredPaymentRow, type SubscriptionPaymentsAdapter } from './subscription-payments.ts'
export { revokePasswordResetTokens } from './verification.ts'
export { makeBusinessProvisioning, type BusinessOwnerRow, type BusinessProvisioningAdapter, type NewBusinessRow } from './business-provisioning.ts'
export { makeBusinessOnboarding, type BusinessOnboardingAdapter, type BusinessProfileRow, type PreloadedContent } from './business-onboarding.ts'
export { makeTrialStore, TRIAL_JOB_ACTOR, type TrialPolicyRow, type TrialStoreAdapter } from './trial-store.ts'
export { makeDefaultMessages, type DefaultMessageRow, type DefaultMessagesAdapter } from './default-messages.ts'
export { makeTemplateCatalog, type TemplateCatalogAdapter, type TemplateContentRow, type TemplateDetailRow, type TemplateRow } from './template-catalog.ts'
export { makeModuleCatalog, type ModuleCatalogAdapter, type ModuleRow, type TenantModuleInputsRow } from './module-catalog.ts'
export { makePlanCatalog, type PlanCatalogAdapter, type PlanRow, type PlanTermsRow } from './plan-catalog.ts'
export { isTenantSuspended, isTenantSuspendedError, makeTenantAdmin, SUBSCRIPTION_HISTORY_LIMIT, type TenantAdminAdapter, type TenantDetailRow, type TenantListFilterRow, type TenantSummaryRow } from './tenant-admin.ts'
