import { test, expect, type Page, type Route } from '@playwright/test'

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const user = { id: 'staff-1', name: 'Staff', email: 'staff@example.test', emailVerified: true, role: 'superadmin', twoFactorEnabled: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
const session = { session: { id: 's', userId: user.id, token: 'fixture-only', expiresAt: '2099-01-01T00:00:00.000Z', createdAt: user.createdAt, updatedAt: user.updatedAt }, user }

async function me(page: Page, body: unknown, status = 200) {
  await page.route('http://localhost:3001/api/me', route => json(route, body, status))
}

const trialPolicy = { days: 14, onExpiry: 'free', freePlanId: '22222222-2222-4222-8222-222222222222', freePlanName: 'Gratis', freePlanIsFree: true, updatedAt: '2026-12-01T00:00:00.000Z', updatedBy: 'migration' }

// The tenant detail also loads its modules (SA-14) and payments (SA-18), and the plans tab the trial policy (SA-08); tests that need them
// register their own route, which wins.
test.beforeEach(async ({ page }) => {
  await page.route('http://localhost:3001/api/platform/tenants/*/modules', route => json(route, []))
  await page.route('http://localhost:3001/api/platform/tenants/*/payments', route => json(route, { visibility: 'masked', items: [] }))
  await page.route('http://localhost:3001/api/platform/trial-policy', route => json(route, trialPolicy))
})

test('sign-in with 2FA goes to /2fa and the code completes it', async ({ page }) => {
  let signed = false
  await page.route('http://localhost:3001/api/auth/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/sign-in/email')) return json(route, { twoFactorRedirect: true, twoFactorMethods: ['totp'] })
    if (path.endsWith('/two-factor/verify-totp')) { signed = true; return json(route, { token: 'fixture-only', user }) }
    if (path.endsWith('/get-session')) return json(route, signed ? session : null)
    return json(route, { status: true })
  })
  await page.goto('/login')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Contraseña', { exact: true }).fill('safe-password-123')
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click()
  await expect(page).toHaveURL('/2fa')
  await page.getByRole('button', { name: 'Verificar', exact: true }).click()
  await expect(page.getByLabel('Código de verificación')).toHaveAttribute('aria-invalid', 'true')
  await page.getByLabel('Código de verificación').fill('123456')
  const request = page.waitForRequest('**/api/auth/two-factor/verify-totp')
  await page.getByRole('button', { name: 'Verificar', exact: true }).click()
  expect((await request).postDataJSON()).toEqual({ code: '123456', trustDevice: false })
  await expect(page).toHaveURL('/auth/complete')
  await expect(page.getByRole('link', { name: 'Ir a la administración de la plataforma' })).toBeVisible()
})

test('admin without a session asks to sign in', async ({ page }) => {
  await me(page, { statusCode: 401 }, 401)
  await page.goto('/admin')
  await expect(page.getByRole('link', { name: 'Ir a iniciar sesión' })).toBeVisible()
})

test('staff without 2FA must enroll before anything else', async ({ page }) => {
  let enrolled = false
  await page.route('http://localhost:3001/api/me', route => json(route, enrolled ? { kind: 'user', id: user.id, platformRole: 'soporte' } : { kind: 'user', id: user.id, twoFactorRequired: true }))
  await page.route('http://localhost:3001/api/auth/two-factor/enable', route => json(route, { method: 'totp', totpURI: 'otpauth://totp/CitasSaaS:staff?secret=JBSWY3DPEHPK3PXP&issuer=CitasSaaS', backupCodes: ['aaaa-1111', 'bbbb-2222'] }))
  await page.route('http://localhost:3001/api/auth/two-factor/verify-totp', route => { enrolled = true; return json(route, { token: 'fixture-only', user }) })
  await page.goto('/admin')
  await page.getByLabel('Tu contraseña', { exact: true }).fill('safe-password-123')
  await page.getByRole('button', { name: 'Activar verificación en dos pasos' }).click()
  await expect(page.getByText('JBSWY3DPEHPK3PXP', { exact: true })).toBeVisible()
  await expect(page.getByText('aaaa-1111', { exact: true })).toBeVisible()
  await page.getByLabel('Código de 6 dígitos').fill('123456')
  await page.getByRole('button', { name: 'Confirmar' }).click()
  // Soporte gets the read-only plans screen, without the staff tab.
  await expect(page.getByRole('tab', { name: 'Planes' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Equipo' })).toHaveCount(0)
})

test('non-staff get no admin screens', async ({ page }) => {
  await me(page, { kind: 'user', id: 'u' })
  await page.goto('/admin')
  await expect(page.getByRole('alert')).toContainText('solo para el equipo interno')
})

test('superadmin lists staff and changes a role', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  const roles: Record<string, string> = { 'staff-2': 'soporte' }
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route =>
    json(route, { users: [user, { ...user, id: 'staff-2', email: 'help@example.test', role: roles['staff-2'], twoFactorEnabled: false }], total: 2 }))
  await page.route('http://localhost:3001/api/auth/admin/set-role', route => {
    const body = route.request().postDataJSON() as { userId: string; role: string }
    roles[body.userId] = body.role
    return json(route, { user: { ...user, id: body.userId, role: body.role } })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Equipo' }).click()
  await expect(page.getByText('help@example.test', { exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Pendiente' })).toBeVisible()
  const request = page.waitForRequest('**/api/auth/admin/set-role')
  await page.getByLabel('Rol de help@example.test').selectOption('finanzas')
  expect((await request).postDataJSON()).toEqual({ userId: 'staff-2', role: 'finanzas' })
  await expect(page.getByText('Rol actualizado', { exact: false })).toBeVisible()
  await expect(page.getByLabel('Rol de help@example.test')).toHaveValue('finanzas')
})

test('adding staff looks the account up by its exact email', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  let lookup: URLSearchParams | undefined
  let roleBody: unknown
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => {
    const query = new URL(route.request().url()).searchParams
    if (query.get('filterField') === 'email') {
      lookup = query
      return json(route, { users: [{ ...user, id: 'staff-3', email: 'ana@x.com', role: 'user' }], total: 1 })
    }
    return json(route, { users: [user], total: 1 })
  })
  await page.route('http://localhost:3001/api/auth/admin/set-role', route => {
    roleBody = route.request().postDataJSON()
    return json(route, { user: { ...user, id: 'staff-3', role: 'soporte' } })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Equipo' }).click()
  await page.getByLabel('Email de una cuenta existente').fill(' Ana@x.com ')
  await page.getByRole('button', { name: 'Añadir al equipo' }).click()
  await expect(page.getByText('Rol actualizado', { exact: false })).toBeVisible()
  expect([lookup?.get('filterOperator'), lookup?.get('filterValue'), lookup?.get('searchValue')]).toEqual(['eq', 'ana@x.com', null])
  expect(roleBody).toEqual({ userId: 'staff-3', role: 'soporte' })
})

test('a backup code completes the 2FA step when the authenticator is lost', async ({ page }) => {
  let signed = false
  await page.route('http://localhost:3001/api/auth/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/two-factor/verify-backup-code')) { signed = true; return json(route, { token: 'fixture-only', user }) }
    if (path.endsWith('/get-session')) return json(route, signed ? session : null)
    return json(route, { status: true })
  })
  await page.goto('/2fa')
  await page.getByRole('button', { name: 'Usar un código de respaldo' }).click()
  await page.getByRole('button', { name: 'Verificar', exact: true }).click()
  await expect(page.getByLabel('Código de respaldo')).toHaveAttribute('aria-invalid', 'true')
  await page.getByLabel('Código de respaldo').fill(' aaaaa-11111 ')
  const request = page.waitForRequest('**/api/auth/two-factor/verify-backup-code')
  await page.getByRole('button', { name: 'Verificar', exact: true }).click()
  expect((await request).postDataJSON()).toEqual({ code: 'aaaaa-11111', trustDevice: false })
  await expect(page).toHaveURL('/auth/complete')
})

test('staff without a password (Google only) are sent to create one before enrolling 2FA', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, twoFactorRequired: true })
  await page.route('http://localhost:3001/api/auth/list-accounts', route => json(route, [{ id: 'a', providerId: 'google', accountId: 'g', userId: user.id }]))
  await page.goto('/admin')
  await expect(page.getByRole('link', { name: 'Crear una contraseña' })).toHaveAttribute('href', '/recuperar-contrasena')
  await expect(page.getByLabel('Tu contraseña', { exact: true })).toHaveCount(0)
})

test('superadmin cannot change their own role, and a refused change shows the stored role again', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route =>
    json(route, { users: [user, { ...user, id: 'staff-2', email: 'help@example.test', role: 'soporte' }], total: 2 }))
  await page.route('http://localhost:3001/api/auth/admin/set-role', route => json(route, { code: 'FORBIDDEN', message: 'no' }, 403))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Equipo' }).click()
  await expect(page.getByText('help@example.test', { exact: true })).toBeVisible()
  await expect(page.getByLabel(`Rol de ${user.email}`)).toHaveCount(0)
  await expect(page.getByRole('row', { name: new RegExp(user.email) }).getByRole('button', { name: 'Quitar del equipo' })).toHaveCount(0)
  await page.getByLabel('Rol de help@example.test').selectOption('finanzas')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('Rol de help@example.test')).toHaveValue('soporte')
})

const plan = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'pro',
  name: 'Pro',
  current: { id: 'v1', version: 1, createdAt: '2026-12-01T00:00:00.000Z', priceCents: 1900, currency: 'USD', maxProfessionals: 3, maxLocations: null, maxBookingsPerMonth: 500, whatsappCredits: 100, smsCredits: 0, modules: ['reminders'] },
  subscribers: { current: 2, outdated: 1 },
}

test('soporte reads plans but cannot change them', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Planes' }).click()
  await expect(page.getByRole('heading', { name: /Pro/ })).toBeVisible()
  await expect(page.getByText('Ilimitado')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Nuevo plan' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Editar/ })).toHaveCount(0)
})

test('superadmin publishes a new version and migrates the tenants on the old one', async ({ page }) => {
  let current = plan
  const bodies: unknown[] = []
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [current]))
  await page.route(`http://localhost:3001/api/platform/plans/${plan.id}`, route => {
    bodies.push(route.request().postDataJSON())
    current = { ...plan, current: { ...plan.current, version: 2, priceCents: 2900 }, subscribers: { current: 0, outdated: 3 } }
    return json(route, current)
  })
  await page.route(`http://localhost:3001/api/platform/plans/${plan.id}/migrations`, route => {
    bodies.push(route.request().postDataJSON())
    current = { ...current, subscribers: { current: 3, outdated: 0 } }
    return json(route, { migrated: 3, version: 2 })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Planes' }).click()
  await page.getByRole('button', { name: 'Editar (nueva versión)' }).click()
  await page.getByLabel('Precio mensual', { exact: true }).fill('29')
  await page.getByLabel('Sedes', { exact: true }).fill('')
  await page.getByRole('button', { name: 'Publicar nueva versión' }).click()
  await expect(page.getByText('Publicaste la versión 2 de Pro.')).toBeVisible()
  expect(bodies[0]).toEqual({ name: 'Pro', terms: { ...plan.current, id: undefined, version: undefined, createdAt: undefined, priceCents: 2900 } })
  await page.getByRole('button', { name: 'Migrar a la versión 2' }).click()
  await page.getByLabel('Motivo de la migración').fill('Nuevo precio')
  await page.getByRole('button', { name: 'Migrar 3 negocios' }).click()
  await expect(page.getByText('Migraste 3 negocios a la versión 2 de Pro.')).toBeVisible()
  expect(bodies[1]).toEqual({ reason: 'Nuevo precio' })
})

const tenantPage = (items: unknown[], total = items.length) => ({ items, page: 1, pageSize: 25, total, verticals: ['barberia'] })
const tenant = { id: 'org-1', name: 'Barbería Ana', slug: 'barberia-ana', createdAt: '2026-11-02T15:00:00.000Z', status: 'trial', vertical: 'barberia', ownerEmail: 'ana@example.test', plan: { id: plan.id, code: 'pro', name: 'Pro', version: 1, outdated: true } }

test('staff list tenants and filter them; only filled filters reach the API', async ({ page }) => {
  const queries: URLSearchParams[] = []
  await me(page, { kind: 'user', id: 'fin', platformRole: 'finanzas' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants**', route => {
    const query = new URL(route.request().url()).searchParams
    queries.push(query)
    return json(route, query.get('status') === 'suspended' ? tenantPage([], 0) : tenantPage([tenant], 30))
  })
  await page.goto('/admin')
  const row = page.getByRole('row', { name: /Barbería Ana/ })
  await expect(row).toContainText('En prueba')
  await expect(row).toContainText('Pro v1')
  await expect(row).toContainText('Versión anterior')
  await expect(row).toContainText('ana@example.test')
  await expect(page.getByText('Página 1 de 2')).toBeVisible()
  expect([...queries[0]!.keys()]).toEqual(['page'])

  await page.getByLabel('Estado', { exact: true }).selectOption('suspended')
  await page.getByLabel('Plan', { exact: true }).selectOption('Pro')
  await page.getByLabel('Buscar por nombre, slug o email del dueño').fill('ana')
  await page.getByRole('button', { name: 'Buscar' }).click()
  await expect(page.getByText('Ningún negocio coincide con la búsqueda.')).toBeVisible()
  const last = queries.at(-1)!
  expect(Object.fromEntries(last)).toEqual({ status: 'suspended', plan: plan.id, query: 'ana', page: '1' })
})

test('paging keeps the filters of the page on screen, even after the form changed', async ({ page }) => {
  const queries: Record<string, string>[] = []
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants**', route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams)
    queries.push(query)
    return json(route, { ...tenantPage([tenant], 30), page: Number(query.page) })
  })
  await page.goto('/admin')
  await page.getByLabel('Estado', { exact: true }).selectOption('trial')
  await page.getByRole('button', { name: 'Buscar' }).click()
  await expect(page.getByText('Página 1 de 2')).toBeVisible()
  // Changed but not searched: the next page still uses the applied filter.
  await page.getByLabel('Estado', { exact: true }).selectOption('suspended')
  await page.getByRole('button', { name: 'Siguiente' }).click()
  await expect(page.getByText('Página 2 de 2')).toBeVisible()
  expect(queries.at(-1)).toEqual({ status: 'trial', page: '2' })
})

test('a page past a total that shrank moves to the new last page', async ({ page }) => {
  const queries: string[] = []
  let shrunk = false
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants**', route => {
    const p = Number(new URL(route.request().url()).searchParams.get('page'))
    queries.push(String(p))
    if (p === 2) shrunk = true
    // 26 tenants at first (2 pages); by the time page 2 is asked for, one left (25, 1 page).
    const total = shrunk ? 25 : 26
    return json(route, { ...tenantPage(p === 2 ? [] : [tenant], total), page: p })
  })
  await page.goto('/admin')
  await expect(page.getByText('Página 1 de 2')).toBeVisible()
  await page.getByRole('button', { name: 'Siguiente' }).click()
  await expect(page.getByRole('row', { name: /Barbería Ana/ })).toBeVisible()
  await expect(page.getByText('25 negocios')).toBeVisible()
  expect(queries).toEqual(['1', '2', '1'])
})

const detail = {
  ...tenant,
  usage: { professionals: { used: 2, limit: 3 }, locations: { used: 1, limit: null }, bookingsThisMonth: { used: 40, limit: 500 }, monthStart: '2026-11-30T23:00:00.000Z', timeZone: 'Europe/Madrid' },
  staff: [{ userId: 'u1', name: 'Ana', email: 'ana@example.test', role: 'owner', joinedAt: '2026-11-02T15:00:00.000Z' }],
  lastAccessAt: null,
  trial: { endsAt: null, used: false },
  statusHistory: [],
  subscriptionHistory: [{ at: '2026-11-02T15:00:00.000Z', kind: 'assigned', from: null, to: { planCode: 'pro', version: 1 }, actor: 'sales@example.test', reason: 'Venta directa' }],
}

test('soporte opens a tenant: usage against limits, staff and history, no plan change', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await expect(page.getByText('Profesionales: 2 de 3')).toBeVisible()
  await expect(page.getByText('Sedes: 1 de Ilimitado')).toBeVisible()
  // December in Madrid starts at 23:00 UTC on Nov 30: the label names December, not November.
  await expect(page.getByText('Reservas de diciembre de 2026: 40 de 500')).toBeVisible()
  await expect(page.getByText('Venta directa', { exact: false })).toBeVisible()
  await expect(page.getByText('Sin datos')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cambiar plan' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Volver a la lista' }).click()
  await expect(page.getByRole('row', { name: /Barbería Ana/ })).toBeVisible()
})

test('superadmin changes a tenant plan with a reason', async ({ page }) => {
  let body: unknown
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/plan', route => {
    body = route.request().postDataJSON()
    return json(route, { tenantId: 'org-1', planId: plan.id })
  })
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await page.getByRole('button', { name: 'Cambiar plan' }).click()
  await expect(page.getByText('Elige un plan y escribe el motivo del cambio.')).toBeVisible()
  await page.getByLabel('Cambiar plan').selectOption(plan.id)
  await page.getByLabel('Motivo del cambio', { exact: true }).fill('Upgrade pedido por el dueño')
  await page.getByRole('button', { name: 'Cambiar plan' }).click()
  await expect(page.getByText('Plan actualizado. Los límites aplican desde ya.')).toBeVisible()
  expect(body).toEqual({ planId: plan.id, reason: 'Upgrade pedido por el dueño' })
})

test('a failed plans request shows next to the plan form, not over the tenant detail', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  let plansCalls = 0
  // The list's plan filter loads first and works; the detail's request for plans fails.
  await page.route('http://localhost:3001/api/platform/plans', route => (plansCalls++ === 0 ? json(route, [plan]) : route.fulfill({ status: 500, body: '' })))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await expect(page.getByText('Profesionales: 2 de 3')).toBeVisible()
  // Scoped to the detail: the hidden list also says "dueño" (search label, column header).
  await expect(page.getByRole('region', { name: 'Barbería Ana' }).getByRole('listitem').filter({ hasText: 'Dueño' })).toBeVisible()
  await expect(page.getByText('No pudimos cargar los planes para cambiarlo. Recarga la página.')).toBeVisible()
  await expect(page.getByText('No pudimos completar la solicitud', { exact: false })).toHaveCount(0)
})

test('superadmin suspends a tenant with a reason, then sees the audit', async ({ page }) => {
  let current = detail
  let body: unknown
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, current))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/suspension', route => {
    body = route.request().postDataJSON()
    current = { ...detail, status: 'suspended', statusHistory: [{ at: '2026-12-20T15:00:00.000Z', kind: 'suspended', actor: 'staff@example.test', reason: 'Impago' }] }
    return json(route, { tenantId: 'org-1', status: 'suspended' })
  })
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await page.getByRole('button', { name: 'Suspender negocio' }).click()
  await expect(page.getByText('Escribe el motivo de la suspensión.')).toBeVisible()
  await page.getByLabel('Motivo de la suspensión').fill('Impago')
  await page.getByRole('button', { name: 'Suspender negocio' }).click()
  await expect(page.getByText('Negocio suspendido: queda en solo lectura y sus datos se conservan.')).toBeVisible()
  expect(body).toEqual({ reason: 'Impago' })
  await expect(page.getByText(/suspendido \(staff@example.test\): Impago/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reactivar negocio' })).toBeVisible()
})

test('a status change another superadmin already made shows what happened and the current status', async ({ page }) => {
  let current = detail
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, current))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/suspension', route => {
    current = { ...detail, status: 'suspended' }
    return json(route, { statusCode: 409, data: { code: 'already_suspended' } }, 409)
  })
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await page.getByLabel('Motivo de la suspensión').fill('Impago')
  await page.getByRole('button', { name: 'Suspender negocio' }).click()
  await expect(page.getByText('Otra persona del equipo ya cambió el estado de este negocio.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reactivar negocio' })).toBeVisible()
})

const apiAccess = { key: 'api-access', name: 'Acceso por API', description: 'Claves de API', stage: 'general' }
const waitlist = { key: 'waitlist', name: 'Lista de espera', description: '', stage: 'beta' }

test('soporte reads the module catalog but cannot change it', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/modules', route => json(route, [apiAccess, waitlist]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Módulos' }).click()
  await expect(page.getByText('Beta (solo negocios con acceso)')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Nuevo módulo' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Editar' })).toHaveCount(0)
})

test('superadmin adds a beta module, then disables it for everyone', async ({ page }) => {
  let modules = [apiAccess]
  const bodies: unknown[] = []
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/modules', route => {
    if (route.request().method() === 'GET') return json(route, modules)
    const body = route.request().postDataJSON()
    bodies.push(body)
    modules = [...modules, body]
    return json(route, body, 201)
  })
  await page.route('http://localhost:3001/api/platform/modules/waitlist', route => {
    // Like the API: only the fields sent change.
    const body = route.request().postDataJSON()
    bodies.push(body)
    const changed = { ...modules.find((m) => m.key === 'waitlist')!, ...body }
    modules = [apiAccess, changed]
    return json(route, changed)
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Módulos' }).click()
  await page.getByRole('button', { name: 'Nuevo módulo' }).click()
  await page.getByLabel('Clave (la que usan los planes)').fill('Lista Espera')
  await page.getByLabel('Nombre', { exact: true }).fill('Lista de espera')
  await page.getByRole('button', { name: 'Agregar módulo' }).click()
  await expect(page.getByText('La clave lleva de 2 a 40 letras minúsculas', { exact: false })).toBeVisible()
  await page.getByLabel('Clave (la que usan los planes)').fill('waitlist')
  await page.getByRole('button', { name: 'Agregar módulo' }).click()
  await expect(page.getByText('Agregaste el módulo Lista de espera.')).toBeVisible()
  await page.getByRole('listitem').filter({ hasText: 'waitlist' }).getByRole('button', { name: 'Editar' }).click()
  await page.getByLabel('Estado', { exact: true }).selectOption('disabled')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Guardaste el módulo Lista de espera: desactivado para todos.')).toBeVisible()
  expect(bodies).toEqual([
    { key: 'waitlist', name: 'Lista de espera', description: '', stage: 'beta' },
    // Only what this form changed: a stale form never undoes a change made meanwhile.
    { stage: 'disabled' },
  ])
})

test('superadmin gives one business access to a beta module, with a reason', async ({ page }) => {
  let body: unknown
  const off = { ...waitlist, enabled: false, source: 'beta', override: null }
  const on = { ...waitlist, enabled: true, source: 'override', override: { enabled: true, reason: 'Piloto', actor: 'staff@example.test', at: '2026-12-20T15:00:00.000Z' } }
  const api = { ...apiAccess, enabled: true, source: 'plan', override: null }
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/modules', route => json(route, [api, off]))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/modules/waitlist', route => {
    body = route.request().postDataJSON()
    return json(route, [api, on])
  })
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await expect(page.getByText('En beta: este negocio no tiene acceso')).toBeVisible()
  await page.getByRole('button', { name: 'Dar acceso a la beta' }).click()
  await expect(page.getByText('Escribe el motivo del cambio de módulos.')).toBeVisible()
  await page.getByLabel('Motivo del cambio de módulos').fill('Piloto')
  await page.getByRole('button', { name: 'Dar acceso a la beta' }).click()
  await expect(page.getByText('Lista de espera: activo para este negocio.')).toBeVisible()
  await expect(page.getByText(/Activado por el equipo para este negocio\. staff@example\.test: Piloto/)).toBeVisible()
  expect(body).toEqual({ enabled: true, reason: 'Piloto' })
})

const barberiaContent = {
  terminology: {
    professional: { singular: 'Barbero', plural: 'Barberos' },
    client: { singular: 'Cliente', plural: 'Clientes' },
    appointment: { singular: 'Turno', plural: 'Turnos' },
    service: { singular: 'Servicio', plural: 'Servicios' },
  },
  services: [{ name: 'Corte de cabello', durationMin: 30, priceCents: 800 }],
  fields: [{ key: 'preferencias-corte', label: 'Preferencias de corte', entity: 'client', type: 'text', required: false }],
  policies: { minNoticeMin: 30, maxAdvanceDays: 30, slotIntervalMin: 15, manualApproval: false, cancellationNoticeHours: 2, noShowAfterMin: 15, reminderHoursBefore: [2] },
  modules: [],
  messages: {},
}
const barberiaTemplate = { id: 'tp-1', key: 'barberia', name: 'Barbería / peluquería', current: { id: 'tv-1', version: 1, content: barberiaContent, createdAt: '2026-12-01T15:00:00.000Z' }, businesses: { current: 3, outdated: 0 } }

test('soporte previews a template booking page but cannot edit it', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/modules', route => json(route, []))
  await page.route('http://localhost:3001/api/platform/templates', route => json(route, [barberiaTemplate]))
  await page.route('http://localhost:3001/api/platform/templates/tp-1', route => json(route, { ...barberiaTemplate, versions: [{ id: 'tv-1', version: 1, createdAt: '2026-12-01T15:00:00.000Z', actor: 'migration' }] }))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Plantillas' }).click()
  await page.getByRole('button', { name: 'Ver plantilla Barbería / peluquería' }).click()
  const preview = page.getByRole('region', { name: 'Vista previa de la página de reservas' })
  await expect(preview.getByText('Reserva tu turno en línea')).toBeVisible()
  await expect(preview.getByText('Corte de cabello')).toBeVisible()
  await expect(preview.getByText('Preferencias de corte')).toBeVisible()
  await expect(preview.getByText('Te recordamos tu turno 2 horas antes.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Editar (nueva versión)' })).toHaveCount(0)
})

test('superadmin publishes a new template version; the preview follows the editor', async ({ page }) => {
  let body: { name: string; content: typeof barberiaContent; baseVersionId: string } | undefined
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/modules', route => json(route, []))
  await page.route('http://localhost:3001/api/platform/templates', route => json(route, [barberiaTemplate]))
  await page.route('http://localhost:3001/api/platform/templates/tp-1', route => {
    if (route.request().method() === 'PUT') {
      body = route.request().postDataJSON()
      return json(route, { ...barberiaTemplate, current: { ...barberiaTemplate.current, id: 'tv-2', version: 2 }, businesses: { current: 0, outdated: 3 } })
    }
    return json(route, { ...barberiaTemplate, versions: [{ id: 'tv-1', version: 1, createdAt: '2026-12-01T15:00:00.000Z', actor: 'migration' }] })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Plantillas' }).click()
  await page.getByRole('button', { name: 'Ver plantilla Barbería / peluquería' }).click()
  await page.getByRole('button', { name: 'Editar (nueva versión)' }).click()
  await page.getByLabel('Servicios de ejemplo').fill('Corte de cabello | 30 | 8\nBarba | 20 | 5.50')
  await expect(page.getByRole('region', { name: 'Vista previa de la página de reservas' }).getByText('Barba')).toBeVisible()
  await page.getByLabel('Recordatorios (horas antes, separadas por comas)').fill('24, dos')
  await page.getByRole('button', { name: 'Publicar versión 2' }).click()
  await expect(page.getByText('Los recordatorios son horas enteras separadas por comas', { exact: false })).toBeVisible()
  await page.getByLabel('Recordatorios (horas antes, separadas por comas)').fill('24, 2')
  await page.getByRole('button', { name: 'Publicar versión 2' }).click()
  await expect(page.getByText('Publicaste la versión 2 de Barbería / peluquería. Los negocios ya creados mantienen la suya.')).toBeVisible()
  expect(body?.content.services).toEqual([
    { name: 'Corte de cabello', durationMin: 30, priceCents: 800 },
    { name: 'Barba', durationMin: 20, priceCents: 550 },
  ])
  expect(body?.content.policies.reminderHoursBefore).toEqual([24, 2])
  // Published from the version that was open, so a version published meanwhile is refused instead of overwritten.
  expect(body?.baseVersionId).toBe('tv-1')
})

const reminderEs = { kind: 'reminder', locale: 'es', subject: 'Recordatorio de tu cita', body: 'Hola {cliente}, te esperamos a las {hora}.', updatedAt: '2026-12-01T15:00:00.000Z', updatedBy: 'migration' }
const reminderEn = { kind: 'reminder', locale: 'en', subject: 'Appointment reminder', body: 'Hi {cliente}, see you at {hora}.', updatedAt: '2026-12-01T15:00:00.000Z', updatedBy: 'migration' }

test('superadmin edits a default message with a live preview; a refused text names the variable', async ({ page }) => {
  const bodies: unknown[] = []
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/messages', route => json(route, [reminderEs, reminderEn]))
  await page.route('http://localhost:3001/api/platform/messages/reminder/es', route => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    if (body.body.includes('{nombre}')) return json(route, { statusCode: 400, statusMessage: 'Bad request', message: 'body: unknown variable {nombre}' }, 400)
    return json(route, { ...reminderEs, ...body, updatedBy: 'staff@example.test' })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Mensajes' }).click()
  const es = page.getByRole('article', { name: 'Recordatorio en español' })
  await expect(es.getByText('Así se lee: Hola Ana, te esperamos a las 10:30.')).toBeVisible()
  await es.getByRole('button', { name: 'Editar' }).click()
  await es.getByLabel('Texto').fill('Hola {nombre}, mañana a las {hora}.')
  await expect(es.getByText('Así se lee: Hola {nombre}, mañana a las 10:30.')).toBeVisible()
  await es.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('unknown variable {nombre}', { exact: false })).toBeVisible()
  await es.getByLabel('Texto').fill('Hola {cliente}, mañana a las {hora}.')
  await es.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Guardaste el mensaje de recordatorio en español.', { exact: false })).toBeVisible()
  await expect(es.getByText('Último cambio', { exact: false })).toContainText('staff@example.test')
  expect(bodies.at(-1)).toEqual({ subject: 'Recordatorio de tu cita', body: 'Hola {cliente}, mañana a las {hora}.' })
})

test('soporte reads the default messages but cannot edit them', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/messages', route => json(route, [reminderEs, reminderEn]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Mensajes' }).click()
  await expect(page.getByRole('article', { name: 'Recordatorio en inglés' }).getByText('Appointment reminder')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Editar' })).toHaveCount(0)
})

// SA-08: free plan and trial.
const freePlan = { ...plan, id: trialPolicy.freePlanId, code: 'gratis', name: 'Gratis', current: { ...plan.current, id: 'v-free', priceCents: 0 } }

test('soporte reads the trial policy but cannot change it', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan, freePlan]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Planes' }).click()
  await expect(page.getByText('Cada prueba dura 14 días. Al terminar sin un plan pagado, el negocio vuelve al plan gratis que tenía antes o pasa al plan Gratis.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cambiar política' })).toHaveCount(0)
})

test('superadmin changes the trial policy; only plans at price 0 are offered as free', async ({ page }) => {
  let body: unknown
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan, freePlan]))
  await page.route('http://localhost:3001/api/platform/trial-policy', route => {
    if (route.request().method() !== 'PUT') return json(route, trialPolicy)
    body = route.request().postDataJSON()
    return json(route, { ...trialPolicy, days: 30, onExpiry: 'block', updatedBy: user.email })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Planes' }).click()
  await page.getByRole('button', { name: 'Cambiar política' }).click()
  await expect(page.getByLabel('Plan gratis').locator('option')).toHaveText(['Elige un plan de precio 0', 'Gratis'])
  await page.getByLabel('Días de prueba').fill('120')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('La prueba dura de 1 a 90 días.')).toBeVisible()
  await page.getByLabel('Días de prueba').fill('30')
  await page.getByLabel('Al terminar').selectOption('block')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Política de prueba guardada.', { exact: false })).toBeVisible()
  await expect(page.getByText('y queda en solo lectura hasta que el equipo decida', { exact: false })).toBeVisible()
  expect(body).toEqual({ days: 30, onExpiry: 'block', freePlanId: trialPolicy.freePlanId })
})

test('superadmin starts the one trial of a tenant; a tenant that had it shows no form', async ({ page }) => {
  let body: unknown
  let started = false
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route =>
    json(route, started ? { ...detail, status: 'trial', trial: { endsAt: '2026-12-29T15:00:00.000Z', used: true } } : detail),
  )
  await page.route('http://localhost:3001/api/platform/tenants/org-1/trial', route => {
    body = route.request().postDataJSON()
    started = true
    return json(route, { tenantId: 'org-1', endsAt: '2026-12-29T15:00:00.000Z' })
  })
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await expect(page.getByText('No la ha usado')).toBeVisible()
  await page.getByLabel('Empezar prueba con el plan').selectOption(plan.id)
  await page.getByLabel('Motivo de la prueba').fill('Demo comercial')
  await page.getByRole('button', { name: 'Empezar prueba' }).click()
  await expect(page.getByText('Prueba iniciada hasta el', { exact: false })).toBeVisible()
  await expect(page.getByText(/^Hasta el /)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Empezar prueba' })).toHaveCount(0)
  expect(body).toEqual({ planId: plan.id, reason: 'Demo comercial' })
})

test('a refused trial says why: a business on a paid plan', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  // On an older version of the plan: the screen cannot tell its price, so it offers the form and the API decides.
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, { ...detail, plan: detail.plan ? { ...detail.plan, outdated: true } : null }))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/trial', route => json(route, { statusCode: 409, statusMessage: 'Conflict', data: { code: 'paid_plan' } }, 409))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await page.getByLabel('Empezar prueba con el plan').selectOption(plan.id)
  await page.getByLabel('Motivo de la prueba').fill('Demo')
  await page.getByRole('button', { name: 'Empezar prueba' }).click()
  await expect(page.getByText('Este negocio tiene un plan pagado: la prueba lo reemplazaría.', { exact: false })).toBeVisible()
})

// SA-05: assisted business creation.
const template = { id: 't1', key: 'barberia', name: 'Barbería', current: { id: 'tv1', version: 1, createdAt: '2026-12-01T00:00:00.000Z', content: {} }, businesses: { current: 0, outdated: 0 } }

test('superadmin creates a business from a template and a plan; its detail opens with what was emailed', async ({ page }) => {
  let body: unknown
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/templates', route => json(route, [template]))
  await page.route('http://localhost:3001/api/platform/tenants', route => {
    body = route.request().postDataJSON()
    return json(route, { tenantId: 'org-1', ownerEmail: 'ana@example.test', ownerHasPassword: false, email: 'sent' }, 201)
  })
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Nuevo negocio' }).click()
  // The list's search and filters stay next to the form: look the fields up inside it.
  const form = page.getByRole('form', { name: 'Nuevo negocio' })
  await form.getByLabel('Nombre del negocio').fill('Barbería Ána Pérez')
  await expect(form.getByLabel('Slug (dirección del negocio)')).toHaveValue('barberia-ana-perez')
  await page.getByRole('button', { name: 'Crear negocio' }).click()
  await expect(page.getByText('Completa todos los campos', { exact: false })).toBeVisible()
  await form.getByLabel('Nombre del dueño').fill('Ana')
  await form.getByLabel('Email del dueño').fill('ana@example.test')
  await form.getByLabel('Tipo de negocio (plantilla)').selectOption('barberia')
  await form.getByLabel('Plan', { exact: true }).selectOption(plan.id)
  await form.getByLabel('Empezar con este plan como prueba gratis', { exact: false }).check()
  await form.getByLabel('Motivo (queda en el historial)').fill('Vendido en feria')
  await page.getByRole('button', { name: 'Crear negocio' }).click()
  await expect(page.getByText('Enviamos a ana@example.test un enlace para crear su contraseña', { exact: false })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Barbería Ana' })).toBeVisible()
  expect(body).toEqual({ name: 'Barbería Ána Pérez', slug: 'barberia-ana-perez', ownerName: 'Ana', ownerEmail: 'ana@example.test', templateKey: 'barberia', planId: plan.id, trial: true, reason: 'Vendido en feria' })
})

test('a taken slug says so', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/templates', route => json(route, [template]))
  await page.route('http://localhost:3001/api/platform/tenants', route => json(route, { statusCode: 409, data: { code: 'slug_taken' } }, 409))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Nuevo negocio' }).click()
  // The list's search and filters stay next to the form: look the fields up inside it.
  const form = page.getByRole('form', { name: 'Nuevo negocio' })
  await form.getByLabel('Nombre del negocio').fill('Barbería Ana')
  await form.getByLabel('Nombre del dueño').fill('Ana')
  await form.getByLabel('Email del dueño').fill('ana@example.test')
  await form.getByLabel('Tipo de negocio (plantilla)').selectOption('barberia')
  await form.getByLabel('Plan', { exact: true }).selectOption(plan.id)
  await form.getByLabel('Motivo (queda en el historial)').fill('Vendido')
  await page.getByRole('button', { name: 'Crear negocio' }).click()
  await expect(page.getByText('Ya existe un negocio con ese slug. Elige otro.')).toBeVisible()
})

test('an owner email that could not be sent is said, on create and on sending it again, and the old note goes', async ({ page }) => {
  let sends = 0
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/templates', route => json(route, [template]))
  await page.route('http://localhost:3001/api/platform/tenants', route => json(route, { tenantId: 'org-1', ownerEmail: 'ana@example.test', ownerHasPassword: false, email: 'failed' }, 201))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/owner-invitation', route =>
    json(route, { ownerEmail: 'ana@example.test', ownerHasPassword: false, email: ['failed', 'uncertain', 'sent'][sends++] }),
  )
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Nuevo negocio' }).click()
  const form = page.getByRole('form', { name: 'Nuevo negocio' })
  await form.getByLabel('Nombre del negocio').fill('Barbería Ana')
  await form.getByLabel('Nombre del dueño').fill('Ana')
  await form.getByLabel('Email del dueño').fill('ana@example.test')
  await form.getByLabel('Tipo de negocio (plantilla)').selectOption('barberia')
  await form.getByLabel('Plan', { exact: true }).selectOption(plan.id)
  await form.getByLabel('Motivo (queda en el historial)').fill('Vendido')
  await form.getByRole('button', { name: 'Crear negocio' }).click()
  const createdNote = page.getByText('Creaste Barbería Ana, pero no pudimos enviar el email a ana@example.test.', { exact: false })
  await expect(createdNote).toBeVisible()
  const resend = page.getByRole('button', { name: 'Enviar de nuevo el email al dueño' })
  await resend.click()
  await expect(createdNote).toHaveCount(0)
  await expect(page.getByText('No pudimos enviar el email a ana@example.test. Inténtalo de nuevo en un momento.')).toBeVisible()
  await resend.click()
  await expect(page.getByText('El servicio de correo no confirmó el email a ana@example.test', { exact: false })).toContainText('un email nuevo anula el enlace anterior')
  await resend.click()
  await expect(page.getByText('Enviamos a ana@example.test un nuevo enlace para crear su contraseña', { exact: false })).toBeVisible()
})

test('soporte sees no button to create a business', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.goto('/admin')
  await expect(page.getByRole('button', { name: 'Ver detalle de Barbería Ana' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Nuevo negocio' })).toHaveCount(0)
})

test('superadmin emails the owner again from the detail', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.route('http://localhost:3001/api/platform/tenants/org-1/owner-invitation', route => json(route, { ownerEmail: 'ana@example.test', ownerHasPassword: false, email: 'sent' }))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
  await page.getByRole('button', { name: 'Enviar de nuevo el email al dueño' }).click()
  await expect(page.getByText('Enviamos a ana@example.test un nuevo enlace para crear su contraseña', { exact: false })).toBeVisible()
})

// SA-17: global providers.
const provider = { id: 'p1', kind: 'smtp', channel: 'email', name: 'Mailpit', settings: { host: 'localhost', port: '1025', from: 'a@b.test' }, secretHints: { password: '…word' }, priority: 1, enabled: true, updatedAt: '2026-12-01T00:00:00.000Z', updatedBy: 'staff@example.test' }

test('soporte sees the providers with hints of their credentials, and no buttons', async ({ page }) => {
  await me(page, { kind: 'user', id: 'sup', platformRole: 'soporte' })
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/providers', route => json(route, [provider]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Proveedores' }).click()
  await expect(page.getByRole('heading', { name: /Mailpit/ })).toBeVisible()
  await expect(page.getByText('guardado …word')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Agregar proveedor' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Enviar prueba' })).toHaveCount(0)
})

test('superadmin adds a provider with its credentials, then tests one', async ({ page }) => {
  let body: unknown
  let testBody: unknown
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/providers', route => {
    if (route.request().method() !== 'POST') return json(route, [provider])
    body = route.request().postDataJSON()
    return json(route, provider, 201)
  })
  await page.route('http://localhost:3001/api/platform/providers/p1/test', route => {
    testBody = route.request().postDataJSON()
    return json(route, { ok: false, error: 'Twilio rejected the message: HTTP 401' })
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Proveedores' }).click()
  await page.getByRole('button', { name: 'Agregar proveedor' }).click()
  await page.getByLabel('Tipo').selectOption('resend')
  await page.getByLabel('Nombre').fill('Resend producción')
  await page.getByLabel('Remitente').fill('no-reply@citas.test')
  await page.getByLabel('API key', { exact: true }).fill('re_live_1234567890')
  // The form checks the priority itself: the browser's own range check would block the submit and hide this message.
  await page.getByLabel('Prioridad (1 se usa primero)').fill('11')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Escribe un nombre y una prioridad de 1 a 10.')).toBeVisible()
  expect(body).toBeUndefined()
  await page.getByLabel('Prioridad (1 se usa primero)').fill('1')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Proveedor agregado. Pruébalo antes de activarlo.')).toBeVisible()
  expect(body).toEqual({ kind: 'resend', name: 'Resend producción', settings: { from: 'no-reply@citas.test' }, priority: 1, enabled: false, secrets: { apiKey: 're_live_1234567890' } })
  await page.getByRole('button', { name: 'Enviar prueba' }).click()
  await page.getByLabel('Email de destino').fill('ana@example.test')
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()
  await expect(page.getByText('Mailpit no aceptó la prueba: Twilio rejected the message: HTTP 401.')).toBeVisible()
  expect(testBody).toEqual({ to: 'ana@example.test' })
})

test('moving a provider to another server asks for its credentials again; a new sender keeps them', async ({ page }) => {
  const bodies: unknown[] = []
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/providers', route => json(route, [provider]))
  await page.route('http://localhost:3001/api/platform/providers/p1', route => {
    bodies.push(route.request().postDataJSON())
    return json(route, provider)
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Proveedores' }).click()
  await page.getByRole('button', { name: 'Cambiar', exact: true }).click()
  await page.getByLabel('Remitente').fill('no-reply@citas.test')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Proveedor actualizado.')).toBeVisible()
  await page.getByRole('button', { name: 'Cambiar', exact: true }).click()
  await page.getByLabel('Servidor').fill('smtp.otro.test')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Cambiaste el tipo o el servidor del proveedor', { exact: false })).toBeVisible()
  expect(bodies).toHaveLength(1)
  await page.getByLabel('Reemplazar las credenciales guardadas').check()
  // Ticked with the fields empty would erase the stored password: refused unless "no login" is chosen on purpose.
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Escribe las credenciales nuevas', { exact: false })).toBeVisible()
  expect(bodies).toHaveLength(1)
  await page.getByLabel('Usuario (opcional)', { exact: true }).fill('mailer')
  await page.getByLabel('Contraseña (opcional)', { exact: true }).fill('nueva-clave')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Proveedor actualizado.')).toBeVisible()
  expect(bodies).toEqual([
    { kind: 'smtp', name: 'Mailpit', settings: { host: 'localhost', port: '1025', from: 'no-reply@citas.test' }, priority: 1, enabled: true },
    { kind: 'smtp', name: 'Mailpit', settings: { host: 'smtp.otro.test', port: '1025', from: 'a@b.test' }, priority: 1, enabled: true, secrets: { user: 'mailer', password: 'nueva-clave' } },
  ])
})

test('a provider moved to a server with no login drops its credentials only when that is chosen', async ({ page }) => {
  const bodies: unknown[] = []
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/providers', route => json(route, [provider]))
  await page.route('http://localhost:3001/api/platform/providers/p1', route => {
    bodies.push(route.request().postDataJSON())
    return json(route, provider)
  })
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Proveedores' }).click()
  await page.getByRole('button', { name: 'Cambiar', exact: true }).click()
  await page.getByLabel('Servidor').fill('relay.interno.test')
  await page.getByLabel('Reemplazar las credenciales guardadas').check()
  await page.getByLabel('Sin usuario ni contraseña', { exact: false }).check()
  await expect(page.getByLabel('Contraseña (opcional)', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Proveedor actualizado.')).toBeVisible()
  expect(bodies).toEqual([{ kind: 'smtp', name: 'Mailpit', settings: { host: 'relay.interno.test', port: '1025', from: 'a@b.test' }, priority: 1, enabled: true, secrets: {} }])
})

test('an S3 provider moved to another endpoint asks for its keys, with no word of a no-login box', async ({ page }) => {
  const s3 = { ...provider, id: 'p2', kind: 's3', channel: 'storage', name: 'Archivos', settings: { bucket: 'b', region: 'us-east-1' }, secretHints: { accessKeyId: '…KEY1', secretAccessKey: '•••' } }
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/providers', route => json(route, [s3]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Proveedores' }).click()
  await page.getByRole('button', { name: 'Cambiar', exact: true }).click()
  await page.getByLabel('Endpoint', { exact: false }).fill('https://otro.example')
  await page.getByRole('button', { name: 'Guardar' }).click()
  const refusal = page.getByText('Cambiaste el tipo o el servidor del proveedor', { exact: false })
  await expect(refusal).toBeVisible()
  await expect(refusal).not.toContainText('Sin usuario ni contraseña')
  await page.getByLabel('Reemplazar las credenciales guardadas').check()
  await expect(page.getByLabel('Sin usuario ni contraseña', { exact: false })).toHaveCount(0)
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Escribe las credenciales nuevas: sin ellas se borrarían las guardadas.', { exact: true })).toBeVisible()
})

test('changing the kind of a provider asks for the new credentials', async ({ page }) => {
  await me(page, { kind: 'user', id: user.id, platformRole: 'superadmin' })
  await page.route('http://localhost:3001/api/auth/admin/list-users**', route => json(route, { users: [], total: 0 }))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/providers', route => json(route, [provider]))
  await page.goto('/admin')
  await page.getByRole('tab', { name: 'Proveedores' }).click()
  await page.getByRole('button', { name: 'Cambiar', exact: true }).click()
  await page.getByLabel('Tipo').selectOption('resend')
  await page.getByLabel('Remitente').fill('no-reply@citas.test')
  // A kind change ticks "replace" itself; with it unticked, the form asks for it.
  await page.getByLabel('Reemplazar las credenciales guardadas').uncheck()
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Cambiaste el tipo o el servidor del proveedor: marca "Reemplazar las credenciales guardadas" y escribe las nuevas.', { exact: true })).toBeVisible()
  await page.getByLabel('Reemplazar las credenciales guardadas').check()
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Escribe las credenciales nuevas: sin ellas se borrarían las guardadas.', { exact: true })).toBeVisible()
})

const payment = {
  id: 'pay-1', amountCents: 1950, currency: 'USD', method: 'transfer', paidOn: '2026-12-01', referenceLast4: '7654', reference: 'TRX-00987654', payerName: 'Ana Pérez', note: null,
  recordedAt: '2026-12-02T15:00:00.000Z', recordedBy: 'fin@example.test', voided: null,
}

async function openTenant(page: Page, platformRole: string) {
  await me(page, { kind: 'user', id: 'staff', platformRole })
  await page.route('http://localhost:3001/api/platform/plans', route => json(route, [plan]))
  await page.route('http://localhost:3001/api/platform/tenants?**', route => json(route, tenantPage([tenant])))
  await page.route('http://localhost:3001/api/platform/tenants/org-1', route => json(route, detail))
  await page.goto('/admin')
  await page.getByRole('button', { name: 'Ver detalle de Barbería Ana' }).click()
}

test('soporte sees payments masked, with no way to record or void one', async ({ page }) => {
  await page.route('http://localhost:3001/api/platform/tenants/org-1/payments', route => json(route, { visibility: 'masked', items: [{ ...payment, reference: null, payerName: null }] }))
  await openTenant(page, 'soporte')
  // The calendar date stays Dec 1 in any browser time zone.
  await expect(page.locator('[data-payment=pay-1]')).toContainText(/19,50.*1 dic 2026/)
  await expect(page.getByText('Transferencia · termina en 7654')).toBeVisible()
  await expect(page.getByText('Tu rol no ve la referencia completa, quién pagó ni las notas.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Registrar pago' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Anular' })).toHaveCount(0)
})

test('finanzas records a payment, then voids it with a reason', async ({ page }) => {
  let items: unknown[] = []
  const bodies: unknown[] = []
  await page.route('http://localhost:3001/api/platform/tenants/org-1/payments', route => {
    if (route.request().method() === 'GET') return json(route, { visibility: 'full', items })
    bodies.push(route.request().postDataJSON())
    items = [payment]
    return json(route, payment, 201)
  })
  await page.route('http://localhost:3001/api/platform/tenants/org-1/payments/pay-1/void', route => {
    bodies.push(route.request().postDataJSON())
    const voided = { ...payment, voided: { at: '2026-12-03T15:00:00.000Z', by: 'fin@example.test', reason: 'Monto equivocado' } }
    items = [voided]
    return json(route, voided)
  })
  await openTenant(page, 'finanzas')
  await expect(page.getByText('Sin pagos registrados.')).toBeVisible()
  // Finanzas manages payments only: the rest of the detail stays read-only.
  await expect(page.getByRole('button', { name: 'Cambiar plan' })).toHaveCount(0)
  await page.getByLabel('Monto').fill('19,50')
  await page.getByLabel('Fecha del pago').fill('2026-12-01')
  await page.getByRole('button', { name: 'Registrar pago' }).click()
  await expect(page.getByText('Escribe la referencia del pago. Solo el efectivo puede ir sin ella.')).toBeVisible()
  await page.getByLabel('Referencia').fill('TRX-00987654')
  await page.getByLabel('Quién pagó (opcional)').fill('Ana Pérez')
  await page.getByRole('button', { name: 'Registrar pago' }).click()
  await expect(page.getByText('Pago registrado.')).toBeVisible()
  await expect(page.getByText('Transferencia · TRX-00987654 · Ana Pérez')).toBeVisible()
  await expect(page.getByLabel('Monto')).toHaveValue('')

  await page.getByRole('button', { name: 'Anular' }).click()
  await page.getByRole('button', { name: 'Anular pago' }).click()
  await expect(page.getByText('Escribe el motivo de la anulación.')).toBeVisible()
  await page.getByLabel('Motivo de la anulación').fill('Monto equivocado')
  await page.getByRole('button', { name: 'Anular pago' }).click()
  await expect(page.getByText('Pago anulado.')).toBeVisible()
  await expect(page.getByText('Anulado por fin@example.test: Monto equivocado')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Anular' })).toHaveCount(0)
  expect(bodies).toEqual([
    { amountCents: 1950, currency: 'USD', method: 'transfer', paidOn: '2026-12-01', reference: 'TRX-00987654', payerName: 'Ana Pérez', note: null },
    { reason: 'Monto equivocado' },
  ])
})
