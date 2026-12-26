import { test, expect, type Page, type Route } from '@playwright/test'

const API = 'http://localhost:3001/api'
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const member = (id: string, name: string, role: string, professional: object | null = null) => ({ id: `m-${id}`, userId: id, name, email: `${id}@x.co`, role, joinedAt: '2026-12-01T00:00:00.000Z', professional })
const me = member('u', 'Olga', 'owner')
const ana = member('ana', 'Ana', 'profesional', { id: 'p1', hasHours: false })
const luis = member('luis', 'Luis', 'admin')
const pending = { id: 'i1', email: 'eva@x.co', role: 'recepcion', expiresAt: '2027-01-02T12:00:00.000Z' }
const received = { businessName: 'Barbería Sol', role: 'recepcion', expiresAt: '2027-01-02T12:00:00.000Z' }

async function business(page: Page, options: { role?: string; tenantId?: string | null; received?: object[] } = {}) {
  const state = { tenantId: options.tenantId === undefined ? 'org-1' : options.tenantId, received: options.received ?? [] }
  await page.route(`${API}/me`, route => json(route, { kind: 'user', id: 'u', ...(state.tenantId ? { tenantId: state.tenantId, role: options.role ?? 'owner' } : {}) }))
  await page.route(`${API}/business-types`, route => json(route, { types: [] }))
  await page.route(`${API}/invitations`, route => json(route, { invitations: state.received }))
  await page.route(/\/api\/tenants\/[^/]+\/profile/, route => json(route, { tenantId: state.tenantId, name: 'Mi negocio', slug: 'mi', templateKey: null, terminology: null, fields: [], policies: null, services: [], canChangeTemplate: false }))
  return state
}

/** Opens the team; returns every write the page sent. */
async function open(page: Page, options: { role?: string; limit?: number | null; answer?: (route: Route) => Promise<void> } = {}) {
  const writes: { method: string; path: string; body: unknown }[] = []
  await business(page, options)
  await page.route(/\/api\/tenants\/org-1\/(team|members|invitations)/, async (route) => {
    const request = route.request()
    const mine = { ...me, role: options.role ?? 'owner' }
    if (request.method() === 'GET') return json(route, { members: [mine, luis, ana, ...(options.role === 'admin' ? [member('boss', 'Jefa', 'owner')] : [])], invitations: [pending, ...(options.role === 'admin' ? [{ ...pending, id: null, email: 'socia@x.co', role: 'owner' }] : [])], professionals: { used: 1, limit: options.limit === undefined ? 1 : options.limit } })
    writes.push({ method: request.method(), path: new URL(request.url()).pathname.replace('/api/tenants/org-1', ''), body: request.postDataJSON() })
    if (options.answer) return options.answer(route)
    if (request.method() === 'POST') return json(route, { id: 'i2', expiresAt: pending.expiresAt, email: 'sent', professionalsFull: true }, 201)
    return json(route, { upcomingAppointments: 3 })
  })
  await page.goto('/negocio')
  await page.getByRole('button', { name: 'Equipo' }).click()
  await expect(page.getByRole('list', { name: 'Miembros' })).toBeVisible()
  return writes
}

test('the team: roles, places in the plan, who has no hours, and nothing to press on oneself', async ({ page }) => {
  await open(page)
  await expect(page.getByText('Profesionales: 1 de 1 de tu plan')).toBeVisible()
  const members = page.getByRole('list', { name: 'Miembros' }).getByRole('listitem')
  await expect(members.filter({ hasText: 'Ana' })).toContainText('Aún no tiene horarios')
  await expect(members.filter({ hasText: 'Olga' })).toContainText('(tú)')
  await expect(members.filter({ hasText: 'Olga' }).getByRole('button')).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Invitaciones pendientes' })).toContainText('eva@x.co')
})

test('an owner invites: the email is checked first, and a full plan is said before and after', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('button', { name: 'Invitar a alguien' }).click()
  await page.getByRole('button', { name: 'Enviar invitación' }).click()
  await expect(page.getByLabel('Email')).toBeFocused()
  expect(writes).toEqual([])
  await page.getByLabel('Email').fill(' nuevo@x.co ')
  await page.getByLabel('Rol', { exact: true }).selectOption('profesional')
  await expect(page.getByText('Tu plan no tiene lugar para otro profesional ahora.')).toBeVisible()
  await page.getByRole('button', { name: 'Enviar invitación' }).click()
  await expect(page.getByText(/Enviamos la invitación a nuevo@x.co.*no podrá aceptar/)).toBeVisible()
  expect(writes).toEqual([{ method: 'POST', path: '/invitations', body: { email: 'nuevo@x.co', role: 'profesional' } }])
})

test('an email that failed says so; sending again and cancelling', async ({ page }) => {
  const writes = await open(page, { answer: route => route.request().method() === 'POST' ? json(route, { id: 'i2', expiresAt: pending.expiresAt, email: 'failed', professionalsFull: false }, 201) : json(route, { id: 'i1', status: 'cancelled' }) })
  await page.getByRole('button', { name: 'Enviar otra vez a eva@x.co' }).click()
  await expect(page.getByText('el correo a eva@x.co no salió')).toBeVisible()
  await page.getByRole('button', { name: 'Cancelar la invitación de eva@x.co' }).click()
  await expect(page.getByText('Cancelaste la invitación de eva@x.co.')).toBeVisible()
  expect(writes.map(w => [w.method, w.path])).toEqual([['POST', '/invitations'], ['DELETE', '/invitations/i1']])
})

test('changing a role and removing: the removal is asked first, and appointments left are said', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('button', { name: 'Cambiar rol de Ana' }).click()
  await expect(page.getByLabel('Rol', { exact: true })).toHaveValue('profesional')
  // The plan is full, but Ana already holds one of its places.
  await expect(page.getByText('Tu plan no tiene lugar para otro profesional ahora.')).toHaveCount(0)
  await page.getByLabel('Rol', { exact: true }).selectOption('recepcion')
  await page.getByRole('button', { name: 'Guardar rol' }).click()
  await expect(page.getByText('Ana ahora tiene el rol de Recepción. Tiene 3 citas próximas que alguien debe atender.')).toBeVisible()
  await page.getByRole('button', { name: 'Quitar a Luis' }).click()
  const question = page.getByRole('group', { name: 'Quitar del equipo' })
  await expect(question).toContainText('claves de API')
  expect(writes).toHaveLength(1)
  await question.getByRole('button', { name: 'Quitar del equipo' }).click()
  await expect(page.getByText('Quitaste a Luis del equipo.')).toBeVisible()
  expect(writes).toEqual([{ method: 'PATCH', path: '/members/m-ana', body: { role: 'recepcion' } }, { method: 'DELETE', path: '/members/m-luis', body: null }])
})

test('an admin does not touch owners nor name them; a refusal keeps the form', async ({ page }) => {
  await open(page, { role: 'admin', answer: route => json(route, { statusCode: 409, data: { code: 'already_member' } }, 409) })
  await expect(page.getByRole('button', { name: 'Quitar a Ana' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Quitar a Jefa' })).toHaveCount(0)
  await expect(page.getByText('socia@x.co')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enviar otra vez a socia@x.co' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Invitar a alguien' }).click()
  await expect(page.getByLabel('Rol', { exact: true }).getByRole('option', { name: 'Dueño' })).toHaveCount(0)
  await page.getByLabel('Email').fill('ana@x.co')
  await page.getByRole('button', { name: 'Enviar invitación' }).click()
  await expect(page.getByRole('alert')).toContainText('ya está en tu equipo')
  await expect(page.getByLabel('Email')).toHaveValue('ana@x.co')
})

test('reception sees neither the team nor the configuration', async ({ page }) => {
  await business(page, { role: 'recepcion' })
  await page.goto('/negocio')
  await expect(page.getByRole('button', { name: 'Servicios' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Equipo' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Tu configuración' })).toHaveCount(0)
})

test('an invited person is told, and accepts only from the link in the email', async ({ page }) => {
  const state = await business(page, { tenantId: null, received: [received] })
  let body: unknown
  await page.route(`${API}/invitations/acceptance`, (route) => { body = route.request().postDataJSON(); state.tenantId = 'org-9'; state.received = []; return json(route, { tenantId: 'org-9' }) })
  await page.goto('/negocio')
  const box = page.getByRole('region', { name: 'Invitaciones' })
  await expect(box).toContainText('Barbería Sol, con el rol de Recepción')
  await expect(box).toContainText('abre el enlace del correo')
  await expect(box.getByRole('button')).toHaveCount(0)
  // Nothing stops them from registering their own instead.
  await expect(page.getByRole('button', { name: 'Crear mi negocio' })).toBeVisible()
  await page.goto('about:blank')
  await page.goto('/negocio#invitacion=inv-1')
  await page.getByRole('button', { name: 'Aceptar la invitación' }).click()
  await expect(page.getByText('Ya eres parte del equipo de Barbería Sol.')).toBeVisible()
  expect(body).toEqual({ invitationId: 'inv-1' })
  await expect(page).toHaveURL(/\/negocio$/)
  await expect(page.getByRole('region', { name: 'Invitaciones' })).toHaveCount(0)
})

test('a link that no longer works, or for another account, says so; one with a business sees invitations too', async ({ page }) => {
  await business(page, { received: [received] })
  await page.route(`${API}/invitations/acceptance`, route => json(route, { statusCode: 404 }, 404))
  await page.goto('/negocio#invitacion=old')
  await expect(page.getByText('Mi negocio')).toBeVisible()
  await page.getByRole('button', { name: 'Aceptar la invitación' }).click()
  await expect(page.getByRole('alert')).toContainText('ya no sirve para tu cuenta')
})

test('signed out with the link: sign in or sign up, and open it again', async ({ page }) => {
  await page.route(`${API}/me`, route => json(route, { statusCode: 401 }, 401))
  await page.goto('/negocio#invitacion=inv-1')
  await expect(page.getByText('vuelve a abrir el enlace del correo')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Crear mi cuenta' })).toHaveAttribute('href', '/registro')
})
