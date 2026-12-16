import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { adminClient, twoFactorClient } from 'better-auth/client/plugins'
import { defaultAc } from 'better-auth/plugins/admin/access'
import { createAuthClient } from 'better-auth/vue'

// Platform staff role names (PLATFORM_ROLES in @saas/core) for the client's typing only:
// the API owns every permission, so this never answers "may I?" (no checkRolePermission).
const namesOnly = defaultAc.newRole({ user: [], session: [] })
export const STAFF_ROLES = { superadmin: namesOnly, soporte: namesOnly, finanzas: namesOnly } as const

// Instantiated by Nuxt's client plugin, never at module import/prerender time.
export function createWebAuthClient(apiBase: string) {
  return createAuthClient({
    baseURL: apiBase.replace(/\/+$/, ''),
    basePath: '/api/auth',
    fetchOptions: { credentials: 'include', retry: 0, timeout: 10_000 },
    // During an agent's OAuth authorization, forwards the page's signed query (`oauth_query`) so
    // sign-in (email or Google) and consent resume that authorization. No-op on any other page.
    // twoFactorClient: sign-in answers `twoFactorRedirect`; the sign-in form sends the user to /2fa.
    plugins: [oauthProviderClient(), twoFactorClient(), adminClient({ roles: { user: namesOnly, ...STAFF_ROLES } })],
  })
}

export type WebAuthClient = ReturnType<typeof createWebAuthClient>
