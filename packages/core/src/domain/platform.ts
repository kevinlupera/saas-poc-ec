import type { Principal } from './principal.ts'

/** Internal staff of the platform itself (not tenant members). See docs SA-18. */
export const PLATFORM_ROLES = ['superadmin', 'soporte', 'finanzas'] as const
export type PlatformRole = (typeof PLATFORM_ROLES)[number]

export const PLATFORM_ACTIONS = [
  'platform:tenants:read',
  /** Change a tenant's platform state: its plan (SA-07), and later its status. */
  'platform:tenants:manage',
  /** Create plans and publish new versions of them (SA-07). Every staff member can read plans with `tenants:read`. */
  'platform:plans:manage',
  /** Add modules to the catalog and move them between general, beta and disabled (SA-14). Every staff member reads them. */
  'platform:modules:manage',
  /** Create vertical templates and publish new versions of them (SA-13). Every staff member reads them. */
  'platform:templates:manage',
  /** Change the platform's default messages to clients (SA-15). Every staff member reads them. */
  'platform:messages:manage',
  /** Configure the global providers (email, WhatsApp, SMS, storage), their credentials and order, and test them (SA-17). Every staff member reads them, without secrets. */
  'platform:providers:manage',
  'platform:staff:manage',
  'platform:payments:read',
  /** Full payment data. Soporte never gets it. */
  'platform:payments:read-full',
  /** Record and void the payments businesses make to the platform (SA-18). */
  'platform:payments:manage',
] as const
export type PlatformAction = (typeof PLATFORM_ACTIONS)[number]

export const PLATFORM_ROLE_ACTIONS: Record<PlatformRole, readonly PlatformAction[]> = {
  superadmin: PLATFORM_ACTIONS,
  soporte: ['platform:tenants:read', 'platform:payments:read'],
  finanzas: ['platform:tenants:read', 'platform:payments:read', 'platform:payments:read-full', 'platform:payments:manage'],
}

export interface PlatformAccess {
  platformRole?: PlatformRole
  /** Staff without a verified second factor: no platform access until they enroll. */
  twoFactorRequired?: boolean
}

/**
 * Staff role comes from `user.role`, which may hold several roles separated by commas.
 * Precedence is fixed so the result never depends on the order they were stored in.
 */
export function resolvePlatformAccess(user: { role?: unknown; twoFactorEnabled?: unknown }): PlatformAccess {
  const held = typeof user.role === 'string' ? user.role.split(',').map((r) => r.trim()) : []
  const platformRole = PLATFORM_ROLES.find((r) => held.includes(r))
  if (!platformRole) return {}
  // 2FA is mandatory for staff. Enabled means the second factor was verified at least once.
  return user.twoFactorEnabled === true ? { platformRole } : { twoFactorRequired: true }
}

export type PaymentVisibility = 'none' | 'masked' | 'full'

/** What a principal may see of payment data. Payment endpoints must use this to decide masking. */
export function paymentVisibility(principal: Principal): PaymentVisibility {
  const actions = principal.platformRole ? PLATFORM_ROLE_ACTIONS[principal.platformRole] : []
  if (actions.includes('platform:payments:read-full')) return 'full'
  return actions.includes('platform:payments:read') ? 'masked' : 'none'
}
