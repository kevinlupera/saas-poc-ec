import { resolvePlatformAccess } from '@saas/core'

type StaffUser = object | null | undefined
const access = (user: StaffUser) => resolvePlatformAccess((user ?? {}) as { role?: unknown; twoFactorEnabled?: unknown })

/**
 * Better Auth's `twoFactor` only intercepts credential sign-in (`/sign-in/email`); Google or an
 * auto sign-in would hand staff a session without the second factor. So a staff member with 2FA
 * only gets a session from the credential sign-in (which the plugin then swaps for a 2FA challenge)
 * or from the `/two-factor/*` verification. No endpoint context (server-side call) fails closed.
 */
export function staffSessionAllowed(user: StaffUser, path: string | undefined): boolean {
  if (!access(user).platformRole) return true
  return path === '/sign-in/email' || (path?.startsWith('/two-factor/') ?? false)
}

/** Better Auth's `/admin/*` endpoints check roles, not 2FA: staff need a verified second factor first. */
export const adminEndpointAllowed = (user: StaffUser) => access(user).platformRole !== undefined

/**
 * User whose sessions die after a role change (`/admin/set-role`, or `/admin/update-user` with a `role`),
 * so a new role never rides on a session that skipped 2FA. `/admin/create-user` needs nothing: a new user
 * has no sessions. Only the user a successful call changed: Better Auth runs after-hooks on failures too
 * (the error is the returned value), and revoking then would let any staff member sign anyone out with a
 * refused request.
 */
export function roleChangeTarget(path: string, body: unknown, returned: unknown): string | undefined {
  if (returned instanceof Error || !writesRole(path, body)) return undefined
  const result = returned as { id?: unknown; user?: { id?: unknown } } | null | undefined
  const id = path === '/admin/set-role' ? result?.user?.id : result?.id
  return typeof id === 'string' ? id : undefined
}

/** Admin calls that write `user.role`: set-role, and update-user when its data carries a role. */
function writesRole(path: string, body: unknown) {
  if (path === '/admin/set-role') return true
  const data = (body as { data?: unknown } | null | undefined)?.data
  return path === '/admin/update-user' && typeof data === 'object' && data !== null && Object.hasOwn(data, 'role')
}

/** A staff member changing their own role (demoting the last superadmin would lock the platform). */
export function ownRoleChange(path: string, body: unknown, sessionUserId: string | undefined) {
  const userId = (body as { userId?: unknown } | null | undefined)?.userId
  return sessionUserId !== undefined && userId === sessionUserId && writesRole(path, body)
}

/**
 * User whose sessions die when 2FA enrollment completes. Sessions opened before enrollment (another device,
 * Google) never passed a second factor, yet the user flag alone would make them staff. Better Auth sets
 * `twoFactorEnabled: true` on a `/two-factor/*` path only when enrollment is verified, then creates the
 * caller's new session, which survives.
 */
export function enrolledUser(path: string | undefined, updated: { id?: unknown; twoFactorEnabled?: unknown } | null | undefined) {
  if (!path?.startsWith('/two-factor/') || updated?.twoFactorEnabled !== true) return undefined
  return typeof updated.id === 'string' ? updated.id : undefined
}
