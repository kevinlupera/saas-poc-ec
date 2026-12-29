import { test, expect, type Page, type Route } from '@playwright/test'

const API = 'http://localhost:3001/api'
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const service = (id: string, name: string, over = {}) => ({ id, name, description: null, category: null, durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0, price: null, hidden: false, archivedAt: null, ...over })
const corte = service('s1', 'Corte', { category: 'Pelo', price: { kind: 'from', amountCents: 800 }, bufferAfterMin: 10 })
const tinte = service('s2', 'Tinte', { hidden: true, price: { kind: 'free', amountCents: null } })
const viejo = service('s3', 'Viejo', { archivedAt: '2026-12-01T00:00:00.000Z' })

/** Opens the services section; returns every write the page sent. */
async function open(page: Page, options: { role?: string; answer?: (route: Route, body: Record<string, unknown>) => Promise<void> } = {}) {
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = []
  await page.route(`${API}/me`, route => json(route, { kind: 'user', id: 'u', tenantId: 'org-1', role: options.role ?? 'owner' }))
  await page.route(`${API}/business-types`, route => json(route, { types: [] }))
  await page.route(`${API}/tenants/org-1/profile`, route => json(route, { tenantId: 'org-1', name: 'Ana', slug: 'ana', templateKey: null, terminology: null, fields: [], policies: null, services: [], canChangeTemplate: false }))
  await page.route(/\/api\/tenants\/org-1\/services/, async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return json(route, { services: [corte, tinte, viejo] })
    const body = request.postDataJSON() as Record<string, unknown>
    const path = new URL(request.url()).pathname.replace('/api/tenants/org-1/services', '')
    writes.push({ method: request.method(), path, body })
    if (options.answer) return options.answer(route, body)
    const before = [corte, tinte, viejo].find(s => path === `/${s.id}`) ?? service('new', '')
    const { archived, ...fields } = body
    return json(route, { ...before, ...fields, ...(archived === undefined ? {} : { archivedAt: archived ? '2026-12-26T00:00:00.000Z' : null }) }, request.method() === 'POST' ? 201 : 200)
  })
  await page.goto('/negocio')
  await page.getByRole('button', { name: 'Servicios' }).click()
  await expect(page.getByRole('region', { name: 'Servicios' }).getByRole('listitem').first()).toBeVisible()
  return writes
}

test('the list shows price, buffers and hidden services; archived ones only when asked', async ({ page }) => {
  await open(page)
  const list = page.getByRole('region', { name: 'Servicios' })
  await expect(list.getByRole('listitem').filter({ hasText: 'Corte' })).toContainText(/30 min · Desde \$\s?8[.,]00/)
  await expect(list.getByText('Agenda ocupada 10 min después')).toBeVisible()
  await expect(list.getByRole('listitem').filter({ hasText: 'Tinte' })).toContainText('(oculto)')
  await expect(list.getByText('Viejo')).toHaveCount(0)
  await list.getByLabel('Mostrar archivados').check()
  await expect(list.getByRole('listitem').filter({ hasText: 'Viejo' })).toContainText('(archivado)')
})

test('the owner creates a service: errors are named first, amounts go in cents', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('button', { name: 'Nuevo servicio' }).click()
  await page.getByLabel('Duración en minutos').fill('2')
  await page.getByLabel('Precio', { exact: true }).selectOption('from')
  await page.getByRole('button', { name: 'Agregar servicio' }).click()
  await expect(page.getByText('Usa un número entero de 5 a 1440.')).toBeVisible()
  await expect(page.getByText('Introduce un precio, por ejemplo 8.50.')).toBeVisible()
  await expect(page.getByLabel('Nombre')).toBeFocused()
  expect(writes).toEqual([])
  await page.getByLabel('Nombre').fill(' Barba ')
  await page.getByLabel('Duración en minutos').fill('20')
  await page.getByLabel('Monto en dólares').fill('5,50')
  await page.getByLabel('Minutos libres después').fill('5')
  await page.getByLabel('Oculto: solo tu equipo').check()
  await page.getByRole('button', { name: 'Agregar servicio' }).click()
  await expect(page.getByText('Agregaste Barba.')).toBeVisible()
  expect(writes).toEqual([{ method: 'POST', path: '', body: { name: 'Barba', category: null, description: null, durationMin: 20, bufferBeforeMin: 0, bufferAfterMin: 5, price: { kind: 'from', amountCents: 550 }, hidden: true } }])
})

test('an edit sends only what changed; archive and restore', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('button', { name: 'Editar Corte' }).click()
  await expect(page.getByLabel('Monto en dólares')).toHaveValue('8.00')
  await page.getByLabel('Duración en minutos').fill('45')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByText('Guardaste Corte.')).toBeVisible()
  await page.getByRole('button', { name: 'Archivar Corte' }).click()
  await expect(page.getByText('Archivaste Corte: ya no se puede reservar.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Editar Corte' })).toHaveCount(0)
  await page.getByLabel('Mostrar archivados').check()
  await page.getByRole('button', { name: 'Restaurar Viejo' }).click()
  await expect(page.getByText('Restauraste Viejo.')).toBeVisible()
  expect(writes).toEqual([
    { method: 'PATCH', path: '/s1', body: { durationMin: 45 } },
    { method: 'PATCH', path: '/s1', body: { archived: true } },
    { method: 'PATCH', path: '/s3', body: { archived: false } },
  ])
})

test('a receptionist sees the services without write buttons', async ({ page }) => {
  await open(page, { role: 'recepcion' })
  await expect(page.getByText('Corte')).toBeVisible()
  for (const name of [/^Editar/, /^Archivar/, 'Nuevo servicio']) await expect(page.getByRole('button', { name })).toHaveCount(0)
})

test('a suspended business says so and keeps the form', async ({ page }) => {
  await open(page, { answer: route => json(route, { code: 'tenant_suspended', message: 'x' }, 423) })
  await page.getByRole('button', { name: 'Nuevo servicio' }).click()
  await page.getByLabel('Nombre').fill('Barba')
  await page.getByRole('button', { name: 'Agregar servicio' }).click()
  await expect(page.getByRole('alert')).toContainText('suspendido')
  await expect(page.getByLabel('Nombre')).toHaveValue('Barba')
})
