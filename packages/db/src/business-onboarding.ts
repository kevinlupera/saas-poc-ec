import { and, asc, eq, isNull, notExists, or, sql } from 'drizzle-orm'
import { appointment } from './appointment-schema.ts'
import { member, organization, session, user } from './auth-schema.ts'
import { copyTemplate, currentTemplate, insertOrganization, sampleServices, setUpBusiness } from './business-setup.ts'
import type { Db } from './index.ts'
import { plan, tenantAccount, trialPolicy, verticalTemplate, verticalTemplateVersion } from './platform-schema.ts'
import { businessProfile, service } from './scheduling-schema.ts'
import { withTenant, type Tx } from './tenant.ts'
import { freeVersionOf } from './trial-store.ts'

/** The parts of a template's content a business starts with. The caller names core's types: core checked what is stored. */
export interface PreloadedContent {
  terminology: unknown
  services: unknown
  fields: unknown
  policies: unknown
}

export interface BusinessProfileRow<C extends PreloadedContent> {
  tenantId: string
  name: string
  slug: string
  templateKey: string | null
  terminology: C['terminology'] | null
  fields: C['fields']
  policies: C['policies'] | null
  services: { id: string; name: string; durationMin: number }[]
  canChangeTemplate: boolean
}

/**
 * Makes `tenantId` the active business of the user's sessions that have none, or one the user no longer belongs to
 * (removing a member leaves their sessions in it), and of `sessionId`. Sessions at work in another business stay there.
 */
async function activate(tx: Tx, tenantId: string, userId: string, sessionId?: string): Promise<void> {
  const membership = tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), sql`${member.organizationId} = "session"."active_organization_id"`))
  await tx
    .update(session)
    .set({ activeOrganizationId: tenantId })
    .where(and(eq(session.userId, userId), or(isNull(session.activeOrganizationId), notExists(membership), sessionId ? eq(session.id, sessionId) : undefined)))
}

/** Driven adapter for the core `BusinessOnboarding` port (NA-01). */
export function makeBusinessOnboarding<C extends PreloadedContent>(db: Db) {
  return {
    async types(): Promise<(Pick<C, keyof PreloadedContent> & { key: string; name: string })[]> {
      const rows = await db
        .select({ key: verticalTemplate.key, name: verticalTemplate.name, content: verticalTemplateVersion.content })
        .from(verticalTemplate)
        .innerJoin(verticalTemplateVersion, eq(verticalTemplateVersion.id, verticalTemplate.currentVersionId))
        .orderBy(asc(verticalTemplate.name))
      return rows.map(({ key, name, content }) => {
        const { terminology, services, fields, policies } = content as C
        return { key, name, terminology, services, fields, policies }
      })
    },

    async register(input: { name: string; slug: string; templateKey: string; userId: string; sessionId?: string }): Promise<{ tenantId: string } | 'already_owner' | 'slug_taken' | 'template_not_found'> {
      return db.transaction(async (tx) => {
        // The free plan, locked first like every plan assignment: the same order, so no deadlock with them.
        const [free] = await tx
          .select({ planId: plan.id })
          .from(trialPolicy)
          .innerJoin(plan, eq(plan.id, trialPolicy.freePlanId))
          .for('share', { of: plan })
        const { rows } = free ? await tx.execute<{ id: string | null }>(sql`select ${freeVersionOf(free.planId)} as id`) : { rows: [] }
        const planVersionId = rows[0]?.id
        // Seeded by migration 0013, and the policy only takes a plan that costs 0. Never go on without a plan: no limits.
        if (!planVersionId) throw new Error('trial_policy names no free plan: run the migrations')
        // One registration per user at a time, so two simultaneous ones cannot both find no business.
        await tx.select({ id: user.id }).from(user).where(eq(user.id, input.userId)).for('update')
        const [owned] = await tx
          .select({ tenantId: member.organizationId })
          .from(member)
          .where(and(eq(member.userId, input.userId), eq(member.role, 'owner')))
          .orderBy(asc(member.createdAt), asc(member.id))
          .limit(1)
        if (owned) {
          // Staff may have created it (SA-05) while the owner was signed in: without this they would be stuck here.
          await activate(tx, owned.tenantId, input.userId)
          return 'already_owner' as const
        }
        const template = await currentTemplate(tx, input.templateKey)
        if (!template) return 'template_not_found' as const
        const tenantId = await insertOrganization(tx, input)
        if (!tenantId) return 'slug_taken' as const
        await setUpBusiness(tx, { tenantId, ownerId: input.userId, template, planVersionId, trialEndsAt: null, actorId: input.userId, reason: 'Registro del negocio por su dueño' })
        // Sessions start in the user's first business (session hook in @saas/auth); those opened before it existed get it now.
        await activate(tx, tenantId, input.userId, input.sessionId)
        return { tenantId }
      })
    },

    async profile(tenantId: string): Promise<BusinessProfileRow<C> | null> {
      return withTenant(db, tenantId, async (tx) => {
        const [org] = await tx
          .select({ name: organization.name, slug: organization.slug, templateKey: tenantAccount.vertical })
          .from(organization)
          .leftJoin(tenantAccount, eq(tenantAccount.organizationId, organization.id))
          .where(eq(organization.id, tenantId))
        if (!org) return null
        const [own] = await tx.select().from(businessProfile).where(eq(businessProfile.tenantId, tenantId))
        const services = await tx
          .select({ id: service.id, name: service.name, durationMin: service.durationMin })
          .from(service)
          .where(eq(service.tenantId, tenantId))
          .orderBy(asc(service.name), asc(service.id))
        const [booked] = await tx.select({ id: appointment.id }).from(appointment).where(eq(appointment.tenantId, tenantId)).limit(1)
        return {
          tenantId,
          ...org,
          terminology: own?.terminology ?? null,
          fields: own?.fields ?? [],
          policies: own?.policies ?? null,
          services,
          canChangeTemplate: !booked,
        }
      })
    },

    async changeTemplate(tenantId: string, templateKey: string): Promise<'ok' | 'tenant_not_found' | 'template_not_found' | 'has_appointments' | 'suspended'> {
      return withTenant(db, tenantId, async (tx) => {
        // Every booking locks this row FOR SHARE (`tenant_writable_check`): a first booking either committed before this
        // and is seen below, or waits for the change.
        const [org] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
        if (!org) return 'tenant_not_found' as const
        const [before] = await tx
          .select({ suspendedAt: tenantAccount.suspendedAt, key: tenantAccount.vertical, versionId: tenantAccount.templateVersionId, content: verticalTemplateVersion.content })
          .from(tenantAccount)
          .leftJoin(verticalTemplateVersion, eq(verticalTemplateVersion.id, tenantAccount.templateVersionId))
          .where(eq(tenantAccount.organizationId, tenantId))
        if (before?.suspendedAt) return 'suspended' as const
        const [booked] = await tx.select({ id: appointment.id }).from(appointment).where(eq(appointment.tenantId, tenantId)).limit(1)
        if (booked) return 'has_appointments' as const
        const template = await currentTemplate(tx, templateKey)
        if (!template) return 'template_not_found' as const
        // Already of this type: nothing to replace, even if staff published a newer version since. A business keeps its own.
        if (before?.versionId && before.key === template.key) return 'ok' as const

        // Only the services still exactly as the earlier template left them: one the business added or edited stays.
        const samples = sampleServices(before?.content)
        if (samples.length) {
          await tx
            .delete(service)
            .where(
              and(
                eq(service.tenantId, tenantId),
                eq(service.bufferBeforeMin, 0),
                eq(service.bufferAfterMin, 0),
                or(...samples.map((s) => and(eq(service.name, s.name), eq(service.durationMin, s.durationMin)))),
              ),
            )
        }
        await copyTemplate(tx, tenantId, template.content)
        const values = { vertical: template.key, templateVersionId: template.versionId }
        await tx
          .insert(tenantAccount)
          .values({ organizationId: tenantId, ...values })
          .onConflictDoUpdate({ target: tenantAccount.organizationId, set: { ...values, updatedAt: sql`now()` } })
        return 'ok' as const
      })
    },
  }
}

export type BusinessOnboardingAdapter = ReturnType<typeof makeBusinessOnboarding>
