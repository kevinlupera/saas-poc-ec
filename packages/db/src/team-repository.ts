import { randomUUID } from 'node:crypto'
import { DrizzleQueryError, and, asc, count, desc, eq, exists, gt, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm'
import { appointment } from './appointment-schema.ts'
import { invitation, member, organization, session, user } from './auth-schema.ts'
import { activate } from './business-setup.ts'
import type { Db } from './index.ts'
import { planVersion, tenantAccount, tenantSubscription } from './platform-schema.ts'
import { location, professional, professionalHours } from './scheduling-schema.ts'
import { withTenant, type Tx } from './tenant.ts'

export type TeamRole = 'owner' | 'admin' | 'recepcion' | 'profesional'

/** Core's rules, given by the composition root: db does not import core. */
export interface TeamRules {
  /** Whether a member with role `actor` may invite, change or remove someone with role `target`. */
  mayManageRole: (actor: string | null | undefined, target: string | null | undefined) => boolean
  invitationDays: number
  maxInvitationsPerDay: number
}

export type PlanLimitHit = { planLimit: 'maxProfessionals' | 'maxLocations' }

const DAY = 86_400_000
/** The first location of a business that has none when its first professional joins or its hours are set. */
const FIRST_LOCATION = 'Principal'

/** The plan limit a pg error names (`plan_limit_check`), also when Drizzle wraps it. */
function planLimitOf(e: unknown): PlanLimitHit | undefined {
  const err = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } }
  const pg = err?.cause ?? err
  if (pg?.code !== '23514') return undefined
  if (pg.constraint === 'plan_limit_professionals') return { planLimit: 'maxProfessionals' }
  if (pg.constraint === 'plan_limit_locations') return { planLimit: 'maxLocations' }
  return undefined
}

/** Runs a write that may take a place in the plan. The limit aborts the whole transaction: nothing of it stays. */
export async function withinPlan<T>(write: () => Promise<T>): Promise<T | PlanLimitHit> {
  try {
    return await write()
  } catch (e) {
    const limit = planLimitOf(e)
    if (limit) return limit
    throw e
  }
}

/** A failed query without Drizzle's message, which lists the parameters: an invitation's id must never reach the logs. */
async function withoutParams<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    throw e instanceof DrizzleQueryError ? new Error('A team query failed', { cause: e.cause }) : e
  }
}

/** For calls that take ids from outside: one Postgres cannot even read (a NUL byte) names nothing. */
async function withIds<T>(run: () => Promise<T>): Promise<T | 'not_found'> {
  try {
    return await withoutParams(run)
  } catch (e) {
    if (((e as Error).cause as { code?: string } | undefined)?.code === '22021') return 'not_found'
    throw e
  }
}

/**
 * One team or schedule (NA-14) change per business at a time, and none while a suspension, a type change or a booking is being decided:
 * the lock they take on the organization row, before any other. No trigger guards `member` or `invitation`, so whether
 * the business is suspended is read here.
 */
export async function lockBusiness(tx: Tx, tenantId: string): Promise<{ name: string; suspended: boolean } | undefined> {
  const [org] = await tx.select({ name: organization.name }).from(organization).where(eq(organization.id, tenantId)).for('no key update')
  if (!org) return undefined
  // A statement of its own, after the lock: one that waited for it would still read the account as it was before.
  const [account] = await tx.select({ suspendedAt: tenantAccount.suspendedAt }).from(tenantAccount).where(eq(tenantAccount.organizationId, tenantId))
  return { name: org.name, suspended: Boolean(account?.suspendedAt) }
}

const roleOf = async (tx: Tx, tenantId: string, userId: string): Promise<string | undefined> =>
  (await tx.select({ role: member.role }).from(member).where(and(eq(member.organizationId, tenantId), eq(member.userId, userId))).limit(1))[0]?.role

const live = (tenantId: string, now: Date) => and(eq(invitation.organizationId, tenantId), eq(invitation.status, 'pending'), gt(invitation.expiresAt, now))

async function professionalUsage(tx: Tx, tenantId: string): Promise<{ used: number; limit: number | null }> {
  const [active] = await tx.select({ n: count() }).from(professional).where(and(eq(professional.tenantId, tenantId), isNull(professional.archivedAt)))
  const [plan] = await tx
    .select({ limit: planVersion.maxProfessionals })
    .from(tenantSubscription)
    .innerJoin(planVersion, eq(planVersion.id, tenantSubscription.planVersionId))
    .where(eq(tenantSubscription.organizationId, tenantId))
  return { used: active?.n ?? 0, limit: plan?.limit ?? null }
}

/** The business's first location; the MVP has one per business. */
export async function firstLocation(tx: Tx, tenantId: string): Promise<{ id: string; timeZone: string } | undefined> {
  const [first] = await tx
    .select({ id: location.id, timeZone: location.timeZone })
    .from(location)
    .where(eq(location.tenantId, tenantId))
    .orderBy(asc(location.createdAt), asc(location.id))
    .limit(1)
  return first
}

/** `firstLocation`, created when there is none (which may hit the plan's limit). Call it under `lockBusiness`. */
export async function ensureLocation(tx: Tx, tenantId: string): Promise<{ id: string; timeZone: string }> {
  return (await firstLocation(tx, tenantId)) ?? (await tx.insert(location).values({ tenantId, name: FIRST_LOCATION }).returning({ id: location.id, timeZone: location.timeZone }))[0]!
}

/** Gives the user an active professional record: theirs, back from an earlier time, or a new one in the first location. */
async function joinAgenda(tx: Tx, tenantId: string, userId: string): Promise<void> {
  const [own] = await tx
    .select({ id: professional.id, archivedAt: professional.archivedAt })
    .from(professional)
    .where(and(eq(professional.tenantId, tenantId), eq(professional.userId, userId)))
    // Active first, then the last one archived.
    .orderBy(sql`${professional.archivedAt} desc nulls first`, desc(professional.createdAt))
    .limit(1)
  if (own) {
    if (own.archivedAt) await tx.update(professional).set({ archivedAt: null }).where(and(eq(professional.tenantId, tenantId), eq(professional.id, own.id)))
    return
  }
  const { id: locationId } = await ensureLocation(tx, tenantId)
  const [person] = await tx.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId))
  // Sign-up takes an empty name, the agenda does not.
  await tx.insert(professional).values({ tenantId, locationId, userId, name: person!.name.trim() || person!.email.split('@')[0]! })
}

/** Archives the user's professional record. Their appointments stay; answers how many are still to come. */
async function leaveAgenda(tx: Tx, tenantId: string, userId: string, now: Date): Promise<number> {
  const left = await tx
    .update(professional)
    .set({ archivedAt: now })
    .where(and(eq(professional.tenantId, tenantId), eq(professional.userId, userId), isNull(professional.archivedAt)))
    .returning({ id: professional.id })
  if (!left.length) return 0
  const [upcoming] = await tx
    .select({ n: count() })
    .from(appointment)
    .where(
      and(
        eq(appointment.tenantId, tenantId),
        inArray(appointment.professionalId, left.map((p) => p.id)),
        gt(appointment.startsAt, now),
        notInArray(appointment.status, ['cancelled', 'no_show']),
        or(ne(appointment.status, 'held'), gt(appointment.holdExpiresAt, now)),
      ),
    )
  return upcoming?.n ?? 0
}

/** Driven adapter for the core `TeamStore` port (NA-13). `member` and `invitation` have no RLS: every query names the business. */
export function makeTeamRepository(db: Db, rules: TeamRules) {
  const { mayManageRole } = rules

  /** Cancels the pending invitations `userId` made and, with `role` (undefined: no longer a member), could not make now. */
  async function cancelInvitationsBeyond(tx: Tx, tenantId: string, userId: string, role: string | undefined, now: Date): Promise<void> {
    const made = await tx.select({ id: invitation.id, role: invitation.role }).from(invitation).where(and(live(tenantId, now), eq(invitation.inviterId, userId)))
    const beyond = made.filter((i) => !mayManageRole(role, i.role)).map((i) => i.id)
    if (beyond.length) await tx.update(invitation).set({ status: 'canceled' }).where(and(eq(invitation.organizationId, tenantId), inArray(invitation.id, beyond)))
  }

  /** The start of every write on a member: who asks, whom it is about, and whether the business keeps an owner after it. */
  async function targetOf(tx: Tx, input: { tenantId: string; actorId: string; memberId: string }, nextRole: TeamRole | undefined) {
    const { tenantId } = input
    const business = await lockBusiness(tx, tenantId)
    const actorRole = await roleOf(tx, tenantId, input.actorId)
    // Whatever the target: who may manage nobody learns nothing about it.
    if (!business || !mayManageRole(actorRole, undefined)) return 'forbidden' as const
    if (business.suspended) return 'suspended' as const
    const [target] = await tx.select({ id: member.id, userId: member.userId, role: member.role }).from(member).where(and(eq(member.organizationId, tenantId), eq(member.id, input.memberId)))
    if (!target) return 'not_found' as const
    if (!mayManageRole(actorRole, target.role) || (nextRole && !mayManageRole(actorRole, nextRole))) return 'forbidden' as const
    if (target.role === 'owner' && nextRole !== 'owner') {
      const [another] = await tx.select({ id: member.id }).from(member).where(and(eq(member.organizationId, tenantId), eq(member.role, 'owner'), ne(member.userId, target.userId))).limit(1)
      if (!another) return 'last_owner' as const
    }
    return target
  }

  const repository = {
    async team(tenantId: string, now: Date) {
      return withTenant(db, tenantId, async (tx) => {
        const members = await tx
          .select({ id: member.id, userId: member.userId, name: user.name, email: user.email, role: member.role, joinedAt: member.createdAt })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(eq(member.organizationId, tenantId))
          .orderBy(asc(member.createdAt), asc(member.id))
        const hours = tx.select({ id: professionalHours.id }).from(professionalHours).where(and(eq(professionalHours.tenantId, professional.tenantId), eq(professionalHours.professionalId, professional.id)))
        const professionals = await tx
          .select({ id: professional.id, userId: professional.userId, hasHours: sql<boolean>`${exists(hours)}` })
          .from(professional)
          .where(and(eq(professional.tenantId, tenantId), isNull(professional.archivedAt), isNotNull(professional.userId)))
        const invitations = await tx
          .select({ id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt })
          .from(invitation)
          .where(live(tenantId, now))
          .orderBy(asc(invitation.email))
        return {
          members: members.map((m) => {
            const pro = professionals.find((p) => p.userId === m.userId)
            return { ...m, professional: pro ? { id: pro.id, hasHours: pro.hasHours } : null }
          }),
          invitations: invitations.map((i) => ({ ...i, role: i.role as TeamRole })),
          professionals: await professionalUsage(tx, tenantId),
        }
      })
    },

    async invite({ tenantId, actorId, email, role, now }: { tenantId: string; actorId: string; email: string; role: TeamRole; now: Date }) {
      return withTenant(db, tenantId, async (tx) => {
        // The inviter first, in every business: their own daily limit holds across the ones they invite from.
        await tx.select({ id: user.id }).from(user).where(eq(user.id, actorId)).for('no key update')
        const business = await lockBusiness(tx, tenantId)
        const actorRole = await roleOf(tx, tenantId, actorId)
        if (!business || !mayManageRole(actorRole, role)) return 'forbidden' as const
        if (business.suspended) return 'suspended' as const
        const [joined] = await tx
          .select({ id: member.id })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(member.organizationId, tenantId), eq(sql`lower(${user.email})`, email)))
          .limit(1)
        if (joined) return 'already_member' as const
        const pending = await tx
          .select({ id: invitation.id, role: invitation.role })
          .from(invitation)
          .where(and(live(tenantId, now), eq(sql`lower(${invitation.email})`, email)))
        // Replacing an invitation cancels it, which takes the same right.
        if (pending.some((i) => !mayManageRole(actorRole, i.role))) return 'forbidden' as const
        const since = new Date(now.getTime() - DAY)
        const madeBy = async (who: ReturnType<typeof eq>) => (await tx.select({ n: count() }).from(invitation).where(and(who, gt(invitation.createdAt, since))))[0]?.n ?? 0
        if ((await madeBy(eq(invitation.organizationId, tenantId))) >= rules.maxInvitationsPerDay || (await madeBy(eq(invitation.inviterId, actorId))) >= rules.maxInvitationsPerDay) return 'too_many' as const

        if (pending.length) await tx.update(invitation).set({ status: 'canceled' }).where(and(eq(invitation.organizationId, tenantId), inArray(invitation.id, pending.map((i) => i.id))))
        const expiresAt = new Date(now.getTime() + rules.invitationDays * DAY)
        // A random UUID: accepting takes it, and only the email carries it to the invited person.
        const id = randomUUID()
        await tx.insert(invitation).values({ id, organizationId: tenantId, email, role, status: 'pending', expiresAt, createdAt: now, inviterId: actorId })
        const { used, limit } = await professionalUsage(tx, tenantId)
        return { id, businessName: business.name, expiresAt, professionalsFull: limit !== null && used >= limit }
      })
    },

    async cancel({ tenantId, actorId, invitationId, now }: { tenantId: string; actorId: string; invitationId: string; now: Date }) {
      return withTenant(db, tenantId, async (tx) => {
        const business = await lockBusiness(tx, tenantId)
        const actorRole = await roleOf(tx, tenantId, actorId)
        if (!business || !mayManageRole(actorRole, undefined)) return 'forbidden' as const
        if (business.suspended) return 'suspended' as const
        const [found] = await tx.select({ role: invitation.role }).from(invitation).where(and(live(tenantId, now), eq(invitation.id, invitationId)))
        if (!found) return 'not_found' as const
        if (!mayManageRole(actorRole, found.role)) return 'forbidden' as const
        await tx.update(invitation).set({ status: 'canceled' }).where(and(eq(invitation.organizationId, tenantId), eq(invitation.id, invitationId)))
        return 'ok' as const
      })
    },

    async changeRole(input: { tenantId: string; actorId: string; memberId: string; role: TeamRole; now: Date }) {
      const { tenantId, role, now } = input
      return withinPlan(() =>
        withTenant(db, tenantId, async (tx) => {
          const target = await targetOf(tx, input, role)
          if (typeof target === 'string') return target
          // By user: nothing in the table stops a person from having two rows in a business.
          await tx.update(member).set({ role }).where(and(eq(member.organizationId, tenantId), eq(member.userId, target.userId)))
          await cancelInvitationsBeyond(tx, tenantId, target.userId, role, now)
          if (role === 'profesional') await joinAgenda(tx, tenantId, target.userId)
          // An admin or owner who takes appointments keeps doing so.
          return { upcomingAppointments: role === 'recepcion' ? await leaveAgenda(tx, tenantId, target.userId, now) : 0 }
        }),
      )
    },

    async remove(input: { tenantId: string; actorId: string; memberId: string; now: Date }) {
      const { tenantId, now } = input
      return withTenant(db, tenantId, async (tx) => {
        const target = await targetOf(tx, input, undefined)
        if (typeof target === 'string') return target
        const { userId } = target
        await tx.delete(member).where(and(eq(member.organizationId, tenantId), eq(member.userId, userId)))
        await cancelInvitationsBeyond(tx, tenantId, userId, undefined, now)
        // As a new sign-in would start: in the business they joined first (`findFirstTenantId`), or in none.
        const [next] = await tx.select({ id: member.organizationId }).from(member).where(eq(member.userId, userId)).orderBy(asc(member.createdAt)).limit(1)
        await tx.update(session).set({ activeOrganizationId: next?.id ?? null }).where(and(eq(session.userId, userId), eq(session.activeOrganizationId, tenantId)))
        return { upcomingAppointments: await leaveAgenda(tx, tenantId, userId, now) }
      })
    },

    async invitationsOf(userId: string, now: Date) {
      const rows = await db
        .select({ businessName: organization.name, role: invitation.role, expiresAt: invitation.expiresAt })
        .from(invitation)
        .innerJoin(organization, eq(organization.id, invitation.organizationId))
        .innerJoin(user, and(eq(user.id, userId), eq(user.emailVerified, true), eq(sql`lower(${user.email})`, sql`lower(${invitation.email})`)))
        .where(and(eq(invitation.status, 'pending'), gt(invitation.expiresAt, now)))
        .orderBy(asc(invitation.expiresAt))
      return rows.map((r) => ({ ...r, role: r.role as TeamRole }))
    },

    async accept({ invitationId, userId, sessionId, now }: { invitationId: string; userId: string; sessionId?: string; now: Date }) {
      const [invited] = await db
        .select({ tenantId: invitation.organizationId })
        .from(invitation)
        .innerJoin(user, and(eq(user.id, userId), eq(user.emailVerified, true), eq(sql`lower(${user.email})`, sql`lower(${invitation.email})`)))
        .where(eq(invitation.id, invitationId))
      if (!invited) return 'not_found' as const
      const { tenantId } = invited
      return withinPlan(() =>
        withTenant(db, tenantId, async (tx) => {
          const business = await lockBusiness(tx, tenantId)
          // Read again under the lock: another request may have used, replaced or cancelled it.
          const [current] = await tx.select({ role: invitation.role }).from(invitation).where(and(live(tenantId, now), eq(invitation.id, invitationId)))
          if (!business || !current?.role) return 'not_found' as const
          if (business.suspended) return 'suspended' as const
          // Someone who became a member by another way meanwhile keeps the role they have.
          if (!(await roleOf(tx, tenantId, userId))) {
            await tx.insert(member).values({ id: randomUUID(), organizationId: tenantId, userId, role: current.role, createdAt: now })
            if (current.role === 'profesional') await joinAgenda(tx, tenantId, userId)
          }
          await tx.update(invitation).set({ status: 'accepted' }).where(and(eq(invitation.organizationId, tenantId), eq(invitation.id, invitationId)))
          await activate(tx, tenantId, userId, sessionId)
          return { tenantId }
        }),
      )
    },
  }
  return {
    ...repository,
    invite: (input: Parameters<typeof repository.invite>[0]) => withoutParams(() => repository.invite(input)),
    cancel: (input: Parameters<typeof repository.cancel>[0]) => withIds(() => repository.cancel(input)),
    changeRole: (input: Parameters<typeof repository.changeRole>[0]) => withIds(() => repository.changeRole(input)),
    remove: (input: Parameters<typeof repository.remove>[0]) => withIds(() => repository.remove(input)),
    accept: (input: Parameters<typeof repository.accept>[0]) => withIds(() => repository.accept(input)),
  }
}

export type TeamRepositoryAdapter = ReturnType<typeof makeTeamRepository>
