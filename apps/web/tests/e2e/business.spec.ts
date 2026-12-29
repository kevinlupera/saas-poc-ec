import { test, expect, type Page, type Route } from '@playwright/test'

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const word = (singular: string) => ({ singular, plural: `${singular}s` })
const type = (key: string, name: string, professional: string, service: string) => ({
  key,
  name,
  terminology: { professional: word(professional), client: word('Cliente'), appointment: word('Turno'), service: word('Servicio') },
  services: [{ name: service, durationMin: 30, priceCents: 800 }],
  fields: [{ key: 'nota', label: `Nota de ${professional}`, entity: 'client', type: 'text', required: true }],
  policies: { minNoticeMin: 60, maxAdvanceDays: 30, slotIntervalMin: 15, manualApproval: false, cancellationNoticeHours: 2, noShowAfterMin: 15, reminderHoursBefore: [2] },
})
const barberia = type('barberia', 'Barbería / peluquería', 'Barbero', 'Corte')
const consultorio = type('consultorio', 'Consultorio / clínica', 'Doctor', 'Consulta general')
const profileOf = (t: typeof barberia, over = {}) => ({
  tenantId: 'org-1', name: 'Barbería Ána', slug: 'barberia-ana', templateKey: t.key, terminology: t.terminology, fields: t.fields, policies: t.policies,
  services: t.services.map((s, i) => ({ id: `s${i}`, name: s.name, durationMin: s.durationMin, hidden: false })), canChangeTemplate: true, ...over,
})

async function api(page: Page, options: { registered?: boolean; role?: string; profile?: object } = {}) {
  const state = { registered: !!options.registered }
  await page.route('http://localhost:3001/api/me', route => json(route, { kind: 'user', id: 'u', ...(state.registered ? { tenantId: 'org-1', role: options.role ?? 'owner' } : {}) }))
  await page.route('http://localhost:3001/api/business-types', route => json(route, { types: [barberia, consultorio] }))
  await page.route('http://localhost:3001/api/tenants/org-1/profile', route => json(route, profileOf(barberia, options.profile)))
  return state
}

test('an owner registers a business: the type previews what it preloads, the slug follows the name', async ({ page }) => {
  const state = await api(page)
  let body: unknown
  await page.route('http://localhost:3001/api/tenants', route => { body = route.request().postDataJSON(); state.registered = true; return json(route, { tenantId: 'org-1' }, 201) })
  await page.goto('/negocio')
  await page.getByRole('button', { name: 'Crear mi negocio' }).click()
  await expect(page.getByText('Elige un tipo de negocio.', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Nombre del negocio')).toBeFocused()
  expect(body).toBeUndefined()
  await page.getByLabel('Nombre del negocio').fill('Barbería Ána')
  await expect(page.getByText('Introduce el nombre de tu negocio.')).toHaveCount(0)
  await expect(page.getByLabel('Dirección de tu negocio')).toHaveValue('barberia-ana')
  await page.getByRole('radio', { name: 'Barbería / peluquería' }).check()
  const preview = page.getByRole('region', { name: 'Empezarás con' })
  for (const text of ['Profesional: Barbero', 'Corte (30 min)', 'Nota de Barbero (obligatorio)', 'Cancelación hasta 2 h antes']) await expect(preview.getByText(text)).toBeVisible()
  await page.getByRole('button', { name: 'Crear mi negocio' }).click()
  await expect(page.getByRole('region', { name: 'Tu configuración' })).toBeVisible()
  expect(body).toEqual({ name: 'Barbería Ána', slug: 'barberia-ana', templateKey: 'barberia' })
})

test('a taken address says so and keeps the form', async ({ page }) => {
  await api(page)
  await page.route('http://localhost:3001/api/tenants', route => json(route, { statusCode: 409, data: { code: 'slug_taken' } }, 409))
  await page.goto('/negocio')
  await page.getByLabel('Nombre del negocio').fill('Ana')
  await page.getByRole('radio', { name: 'Barbería / peluquería' }).check()
  await page.getByRole('button', { name: 'Crear mi negocio' }).click()
  await expect(page.getByRole('alert')).toContainText('ya está en uso')
  await expect(page.getByLabel('Nombre del negocio')).toHaveValue('Ana')
})

test('an owner who already has a business, created meanwhile, is shown it', async ({ page }) => {
  const state = await api(page)
  await page.route('http://localhost:3001/api/tenants', route => { state.registered = true; return json(route, { statusCode: 409, data: { code: 'already_owner' } }, 409) })
  await page.goto('/negocio')
  await page.getByLabel('Nombre del negocio').fill('Ana')
  await page.getByRole('radio', { name: 'Barbería / peluquería' }).check()
  await page.getByRole('button', { name: 'Crear mi negocio' }).click()
  await expect(page.getByRole('region', { name: 'Tu configuración' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the owner changes the type before the first booking', async ({ page }) => {
  await api(page, { registered: true })
  let body: unknown
  await page.route('http://localhost:3001/api/tenants/org-1/template', route => { body = route.request().postDataJSON(); return json(route, profileOf(consultorio)) })
  await page.goto('/negocio')
  await page.getByRole('button', { name: 'Cambiar tipo de negocio' }).click()
  await page.getByRole('radio', { name: 'Consultorio / clínica' }).check()
  await page.getByRole('button', { name: 'Cambiar tipo', exact: true }).click()
  await expect(page.getByText('Profesional: Doctor')).toBeVisible()
  expect(body).toEqual({ templateKey: 'consultorio' })
})

test('a booking that arrived meanwhile stops the change', async ({ page }) => {
  await api(page, { registered: true })
  await page.route('http://localhost:3001/api/tenants/org-1/template', route => json(route, { statusCode: 409, data: { code: 'has_appointments' } }, 409))
  await page.goto('/negocio')
  await page.getByRole('button', { name: 'Cambiar tipo de negocio' }).click()
  await page.getByRole('radio', { name: 'Consultorio / clínica' }).check()
  await page.getByRole('button', { name: 'Cambiar tipo', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('ya tiene una reserva')
})

test('no type change with bookings, nor for staff who do not manage the business', async ({ page }) => {
  await api(page, { registered: true, profile: { canChangeTemplate: false } })
  await page.goto('/negocio')
  await expect(page.getByText('ya no se puede cambiar', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cambiar tipo de negocio' })).toHaveCount(0)
  await page.unrouteAll()
  await api(page, { registered: true, role: 'recepcion' })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Servicios' })).toBeVisible()
  // Reception does not see the settings at all (NA-13).
  await expect(page.getByRole('region', { name: 'Tu configuración' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Cambiar tipo de negocio' })).toHaveCount(0)
})

test('signed out: a link to sign in; API down: retry', async ({ page }) => {
  await page.route('http://localhost:3001/api/me', route => json(route, { statusCode: 401 }, 401))
  await page.goto('/negocio')
  await expect(page.getByRole('link', { name: 'Ir a iniciar sesión' })).toBeVisible()
  await page.unrouteAll()
  await page.route('http://localhost:3001/api/me', route => route.abort('failed'))
  await page.reload()
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible()
})
