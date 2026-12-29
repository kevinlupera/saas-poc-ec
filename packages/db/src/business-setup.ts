// Steps shared by the two ways a business is created, by staff (SA-05) and by its owner (NA-01), and by joining one
// (NA-13). Each runs inside the caller's transaction.
import { randomUUID } from 'node:crypto'
import { and, eq, isNull, notExists, or, sql } from 'drizzle-orm'
import { member, organization, session } from './auth-schema.ts'
import { subscriptionEvent, tenantAccount, tenantSubscription, verticalTemplate, verticalTemplateVersion } from './platform-schema.ts'
import { businessProfile, service } from './scheduling-schema.ts'
import { withTenant, type Tx } from './tenant.ts'

export interface CurrentTemplate {
  key: string
  versionId: string
  content: unknown
}

/** The template with that key, at its current version. */
export async function currentTemplate(tx: Tx, key: string): Promise<CurrentTemplate | undefined> {
  const [row] = await tx
    .select({ key: verticalTemplate.key, versionId: verticalTemplateVersion.id, content: verticalTemplateVersion.content })
    .from(verticalTemplate)
    .innerJoin(verticalTemplateVersion, eq(verticalTemplateVersion.id, verticalTemplate.currentVersionId))
    .where(eq(verticalTemplate.key, key))
  return row
}

/** The new organization's id, or undefined when another one has the slug. */
export async function insertOrganization(tx: Tx, input: { name: string; slug: string }): Promise<string | undefined> {
  const [org] = await tx
    .insert(organization)
    .values({ id: randomUUID(), name: input.name, slug: input.slug, createdAt: new Date() })
    .onConflictDoNothing({ target: organization.slug })
    .returning({ id: organization.id })
  return org?.id
}

/** The sample services of a template version's content, as catalog rows: a sample's price is a fixed one, or not set. */
function sampleServices(content: unknown) {
  const services = (content as { services?: unknown })?.services
  if (!Array.isArray(services)) return []
  return services.flatMap((s) => {
    const { name, durationMin, priceCents } = (s ?? {}) as { name?: unknown; durationMin?: unknown; priceCents?: unknown }
    if (typeof name !== 'string' || typeof durationMin !== 'number' || !Number.isInteger(durationMin) || durationMin <= 0) return []
    return [{ name, durationMin, ...(typeof priceCents === 'number' ? { priceKind: 'fixed' as const, priceCents } : {}) }]
  })
}

/**
 * Copies a template version's terminology, fields, policies and sample services into the business's own rows: the
 * template is only a starting point (a new version never changes them). Written as this tenant, under its RLS.
 */
export async function copyTemplate(tx: Tx, tenantId: string, content: unknown): Promise<void> {
  // Checked by core (`validateTemplateContent`) before the version was stored; versions never change.
  const { terminology, fields, policies } = content as { terminology: unknown; fields: unknown; policies: unknown }
  const values = { terminology, fields, policies }
  const services = sampleServices(content)
  await withTenant(tx, tenantId, async (t) => {
    await t
      .insert(businessProfile)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({ target: businessProfile.tenantId, set: { ...values, updatedAt: sql`now()` } })
    if (services.length) await t.insert(service).values(services.map((s) => ({ tenantId, ...s, fromTemplate: true })))
  })
}

/** Everything a new organization needs to be a business: owner, type, plan (or trial) with its history, configuration. */
export async function setUpBusiness(
  tx: Tx,
  input: { tenantId: string; ownerId: string; template: CurrentTemplate; planVersionId: string; trialEndsAt: Date | null; actorId: string; reason: string },
): Promise<void> {
  const { tenantId: organizationId, template, planVersionId, trialEndsAt } = input
  await tx.insert(member).values({ id: randomUUID(), organizationId, userId: input.ownerId, role: 'owner', createdAt: new Date() })
  await tx.insert(tenantAccount).values({
    organizationId,
    vertical: template.key,
    templateVersionId: template.versionId,
    trialStartedAt: trialEndsAt ? sql`now()` : null,
  })
  await tx.insert(tenantSubscription).values({ organizationId, planVersionId, status: trialEndsAt ? 'trial' : 'active', trialEndsAt })
  await tx.insert(subscriptionEvent).values({ organizationId, kind: 'assigned', fromPlanVersionId: null, toPlanVersionId: planVersionId, actorId: input.actorId, reason: input.reason.slice(0, 500) })
  await copyTemplate(tx, organizationId, template.content)
}

/**
 * Makes `tenantId` the active business of the user's sessions that have none, or one the user no longer belongs to
 * (a membership deleted by other means than removing them, NA-13), and of `sessionId`. Sessions at work in another business stay there.
 */
export async function activate(tx: Tx, tenantId: string, userId: string, sessionId?: string): Promise<void> {
  const membership = tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), sql`${member.organizationId} = "session"."active_organization_id"`))
  await tx
    .update(session)
    .set({ activeOrganizationId: tenantId })
    .where(and(eq(session.userId, userId), or(isNull(session.activeOrganizationId), notExists(membership), sessionId ? eq(session.id, sessionId) : undefined)))
}
