import { resolvePlatformAccess } from '@saas/core'

type StaffUser = object | null | undefined
const access = (user: StaffUser) => resolvePlatformAccess((user ?? {}) as { role?: unknown; twoFactorEnabled?: unknown })
/** Holds a platform role, with or without 2FA. */
const isStaff = (user: StaffUser) => {
  const a = access(user)
  return a.platformRole !== undefined || a.twoFactorRequired === true
}

/**
 * Better Auth's `twoFactor` only intercepts credential sign-in (`/sign-in/email`); Google or an
 * auto sign-in would hand staff a session without the second factor. So a staff member with 2FA
 * only gets a session from the credential sign-in (which the plugin then swaps for a 2FA challenge)
 * or from the `/two-factor/*` verification; a missing path fails closed for them. An unknown user (no
 * endpoint context to look it up, a server-side call, or no row) fails closed for everyone.
 */
export function staffSessionAllowed(user: StaffUser, path: string | undefined): boolean {
  if (!user) return false
  if (!access(user).platformRole) return true
  // `/change-password` with `revokeOtherSessions` replaces the caller's own session, which already passed 2FA.
  return path === '/sign-in/email' || path === '/change-password' || (path?.startsWith('/two-factor/') ?? false)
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

function dataHas(body: unknown, key: string) {
  const data = (body as { data?: unknown } | null | undefined)?.data
  return typeof data === 'object' && data !== null && Object.hasOwn(data, key)
}

/** Admin calls that write `user.role`: set-role, and update-user when its data carries a role. */
function writesRole(path: string, body: unknown) {
  return path === '/admin/set-role' || (path === '/admin/update-user' && dataHas(body, 'role'))
}

/**
 * `/admin/update-user` and `/admin/create-user` store any `data` key, `twoFactorEnabled` included (its
 * `input: false` does not apply to them). Setting it true grants a platform role without TOTP; setting
 * it false on another superadmin, plus `set-user-password`, takes over their account. Only the
 * `/two-factor/*` flow may change it.
 */
export function twoFactorFlagWrite(path: string, body: unknown) {
  return (path === '/admin/update-user' || path === '/admin/create-user') && dataHas(body, 'twoFactorEnabled')
}

/**
 * A staff member changing their own role (demoting the last superadmin would lock the platform). `userId` is
 * read the way Better Auth's body schema reads it (`z.coerce.string()`), so `["<own id>"]` is caught too.
 */
export function ownRoleChange(path: string, body: unknown, sessionUserId: string | undefined) {
  const raw = (body as { userId?: unknown } | null | undefined)?.userId
  const userId = raw === undefined || raw === null ? undefined : String(raw)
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

/**
 * User who may have just stored or renewed a trusted device: a successful `/two-factor/verify-*`, or a
 * `/sign-in/email` (a trusted device renews itself there). "Trust this device" skips TOTP for 30 days and
 * survives password reset, role change and sign-out, so staff never keep one. The caller reads the user
 * again (`isStaffUser`) before deleting: the user in the response was read when the request began, and a
 * role change during it would otherwise leave the device trusted.
 */
export function signedInUser(path: string, returned: unknown): string | undefined {
  if (returned instanceof Error || !(path.startsWith('/two-factor/verify-') || path === '/sign-in/email')) return undefined
  const user = (returned as { user?: { id?: unknown } } | null | undefined)?.user
  return typeof user?.id === 'string' ? user.id : undefined
}

/** Holds a platform role, with or without 2FA (for a user read fresh from the database). */
export const isStaffUser = (user: StaffUser) => isStaff(user)
