import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm'
import { account, member, organization, user } from './auth-schema.ts'
import type { Db } from './index.ts'
import { plan, subscriptionEvent, tenantAccount, tenantSubscription, verticalTemplate, verticalTemplateVersion } from './platform-schema.ts'
import { service } from './scheduling-schema.ts'
import { withTenant } from './tenant.ts'

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/** Mirrors `NewBusiness` in @saas/core (db does not depend on core). */
export interface NewBusinessRow {
  name: string
  slug: string
  ownerEmail: string
  ownerName: string
  templateKey: string
  planId: string
  trial: boolean
  reason: string
  actorId: string
  trialEndsAt: Date | null
}

export interface BusinessOwnerRow {
  userId: string
  email: string
  name: string
  hasPassword: boolean
}

/** The services of a template version's content, as far as the business catalog can hold them (no prices yet). */
function sampleServices(content: unknown): { name: string; durationMin: number }[] {
  const services = (content as { services?: unknown })?.services
  if (!Array.isArray(services)) return []
  return services.flatMap((s) => {
    const { name, durationMin } = (s ?? {}) as { name?: unknown; durationMin?: unknown }
    return typeof name === 'string' && typeof durationMin === 'number' && Number.isInteger(durationMin) && durationMin > 0 ? [{ name, durationMin }] : []
  })
}

/** Thrown inside the transaction to roll it back; `create` answers `'owner_unverified'`. */
class UnverifiedOwnerSignal extends Error {}

/** Driven adapter for the core `BusinessProvisioning` port (SA-05): Better Auth's organization tables and the platform's. */
export function makeBusinessProvisioning(db: Db) {
  const ownerOf = async (q: Pick<Db, 'select'>, userId: string) => {
    const [row] = await q
      .select({
        userId: user.id,
        email: user.email,
        name: user.name,
        // Qualified by hand: Drizzle leaves a lone table's columns unqualified, and `id` would then be the account's.
        hasPassword: sql<boolean>`exists (select 1 from ${account} a where a.user_id = "user"."id" and a.provider_id = 'credential' and a.password is not null)`,
      })
      .from(user)
      .where(eq(user.id, userId))
    return row!
  }

  /** One transaction; an unverified owner account rolls it back with `UnverifiedOwnerSignal`. */
  const createIn = (input: NewBusinessRow) =>
    db.transaction(async (tx) => {
      // Plan first, as plan changes lock it first: the same order, so no deadlock with them.
      const [target] = await tx.select({ current: plan.currentVersionId }).from(plan).where(eq(plan.id, input.planId)).for('share')
      if (!target?.current) return 'plan_not_found' as const
      const [template] = await tx
        .select({ versionId: verticalTemplateVersion.id, content: verticalTemplateVersion.content })
        .from(verticalTemplate)
        .innerJoin(verticalTemplateVersion, eq(verticalTemplateVersion.id, verticalTemplate.currentVersionId))
        .where(eq(verticalTemplate.key, input.templateKey))
      if (!template) return 'template_not_found' as const

      const tenantId = randomUUID()
      const [org] = await tx
        .insert(organization)
        .values({ id: tenantId, name: input.name, slug: input.slug, createdAt: new Date() })
        .onConflictDoNothing({ target: organization.slug })
        .returning({ id: organization.id })
      if (!org) return 'slug_taken' as const

      // The owner: the account with that email, or a new one. It is created verified, because its first password
      // comes from the link mailed to that address, which proves it. Unique email: a concurrent sign-up wins and is used.
      // Matched without case, as Better Auth stores emails lowercased but older rows may not be.
      const findOwner = () =>
        tx.select({ id: user.id, verified: user.emailVerified }).from(user).where(eq(sql`lower(${user.email})`, input.ownerEmail)).limit(1).for('update')
      if (!(await findOwner()).length) {
        await tx.insert(user).values({ id: randomUUID(), name: input.ownerName, email: input.ownerEmail, emailVerified: true }).onConflictDoNothing({ target: user.email })
      }
      // Read again whichever way: a sign-up that won the race above made an unverified account, checked below too.
      const [ownerRow] = await findOwner()
      // An account nobody proved the address of: whoever signed it up may not be the customer (with a password, a
      // social login, tokens...) and would own the business once the customer clicks a verification email. Refused
      // whole (the transaction rolls back): the owner verifies it by signing in, or staff use another address.
      if (!ownerRow!.verified) throw new UnverifiedOwnerSignal()
      await tx.insert(member).values({ id: randomUUID(), organizationId: tenantId, userId: ownerRow!.id, role: 'owner', createdAt: new Date() })

      await tx.insert(tenantAccount).values({
        organizationId: tenantId,
        vertical: input.templateKey,
        templateVersionId: template.versionId,
        trialStartedAt: input.trialEndsAt ? sql`now()` : null,
      })
      await tx.insert(tenantSubscription).values({
        organizationId: tenantId,
        planVersionId: target.current,
        status: input.trialEndsAt ? 'trial' : 'active',
        trialEndsAt: input.trialEndsAt,
      })
      const reason = input.trialEndsAt ? `Alta asistida, prueba hasta ${input.trialEndsAt.toISOString().slice(0, 10)}: ${input.reason}` : `Alta asistida: ${input.reason}`
      await tx.insert(subscriptionEvent).values({ organizationId: tenantId, kind: 'assigned', fromPlanVersionId: null, toPlanVersionId: target.current, actorId: input.actorId, reason: reason.slice(0, 500) })

      // The template's sample services, copied into the business's own catalog: the template is only a starting
      // point (a new template version never changes them). Business rows: written as this tenant, under its RLS.
      const services = sampleServices(template.content)
      if (services.length) await withTenant(tx, tenantId, (t) => t.insert(service).values(services.map((s) => ({ tenantId, name: s.name, durationMin: s.durationMin }))))
      return { tenantId, owner: await ownerOf(tx, ownerRow!.id) }
    })

  return {
    async create(input: NewBusinessRow): Promise<{ tenantId: string; owner: BusinessOwnerRow } | 'slug_taken' | 'plan_not_found' | 'template_not_found' | 'owner_unverified'> {
      if (!isUuid(input.planId)) return 'plan_not_found'
      try {
        return await createIn(input)
      } catch (e) {
        if (e instanceof UnverifiedOwnerSignal) return 'owner_unverified'
        throw e
      }
    },

    async firstOwner(tenantId: string): Promise<{ owner: BusinessOwnerRow | null; businessName: string } | 'tenant_not_found'> {
      const [org] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, tenantId))
      if (!org) return 'tenant_not_found'
      const [first] = await db
        .select({ userId: member.userId })
        .from(member)
        .where(and(eq(member.organizationId, tenantId), eq(member.role, 'owner'), isNotNull(member.userId)))
        .orderBy(asc(member.createdAt), asc(member.id))
        .limit(1)
      return { owner: first ? await ownerOf(db, first.userId) : null, businessName: org.name }
    },
  }
}

export type BusinessProvisioningAdapter = ReturnType<typeof makeBusinessProvisioning>
