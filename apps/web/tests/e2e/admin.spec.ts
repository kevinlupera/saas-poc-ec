import { test, expect, type Page, type Route } from '@playwright/test'

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const user = { id: 'staff-1', name: 'Staff', email: 'staff@example.test', emailVerified: true, role: 'superadmin', twoFactorEnabled: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
const session = { session: { id: 's', userId: user.id, token: 'fixture-only', expiresAt: '2099-01-01T00:00:00.000Z', createdAt: user.createdAt, updatedAt: user.updatedAt }, user }

async function me(page: Page, body: unknown, status = 200) {
  await page.route('http://localhost:3001/api/me', route => json(route, body, status))
}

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
  await expect(page.getByText('Tu rol (soporte) aún no tiene pantallas', { exact: false })).toBeVisible()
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
  await expect(page.getByText('help@example.test', { exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Pendiente' })).toBeVisible()
  const request = page.waitForRequest('**/api/auth/admin/set-role')
  await page.getByLabel('Rol de help@example.test').selectOption('finanzas')
  expect((await request).postDataJSON()).toEqual({ userId: 'staff-2', role: 'finanzas' })
  await expect(page.getByText('Rol actualizado', { exact: false })).toBeVisible()
  await expect(page.getByLabel('Rol de help@example.test')).toHaveValue('finanzas')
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
  await expect(page.getByText('help@example.test', { exact: true })).toBeVisible()
  await expect(page.getByLabel(`Rol de ${user.email}`)).toHaveCount(0)
  await expect(page.getByRole('row', { name: new RegExp(user.email) }).getByRole('button', { name: 'Quitar del equipo' })).toHaveCount(0)
  await page.getByLabel('Rol de help@example.test').selectOption('finanzas')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('Rol de help@example.test')).toHaveValue('soporte')
})
