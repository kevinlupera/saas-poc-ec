import { test, expect, type Page, type Route } from '@playwright/test'

const API = 'http://localhost:3001/api'
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const opening = [1, 2, 3, 4, 5].map(weekday => ({ weekday, start: '09:00', end: '19:00' }))
const split = [{ weekday: 1, start: '09:00', end: '13:00' }, { weekday: 1, start: '15:00', end: '19:00' }]
const stored = { timeZone: 'America/Guayaquil', blocks: opening, professionals: [{ id: 'p1', name: 'Ana', blocks: split }, { id: 'p2', name: 'Luis', blocks: [] }] }

/** Opens the hours section; returns every write the page sent. */
async function open(page: Page, options: { role?: string; answer?: (route: Route) => Promise<void> } = {}) {
  const writes: { path: string; blocks: unknown }[] = []
  await page.route(`${API}/me`, route => json(route, { kind: 'user', id: 'u', tenantId: 'org-1', role: options.role ?? 'owner' }))
  await page.route(`${API}/business-types`, route => json(route, { types: [] }))
  await page.route(`${API}/invitations`, route => json(route, { invitations: [] }))
  await page.route(`${API}/tenants/org-1/profile`, route => json(route, { tenantId: 'org-1', name: 'Ana', slug: 'ana', templateKey: null, terminology: null, fields: [], policies: null, services: [], canChangeTemplate: false }))
  await page.route(/\/api\/tenants\/org-1\/(professionals\/p\d\/)?schedule$/, async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return json(route, stored)
    writes.push({ path: new URL(request.url()).pathname.replace('/api/tenants/org-1/', ''), blocks: (request.postDataJSON() as { blocks: unknown }).blocks })
    return options.answer ? options.answer(route) : json(route, stored)
  })
  await page.goto('/negocio')
  await page.getByRole('button', { name: 'Horarios' }).click()
  await expect(page.getByRole('region', { name: 'Horarios' }).getByRole('listitem').first()).toBeVisible()
  return writes
}

test('the week of the business and of each professional, split shifts included', async ({ page }) => {
  await open(page)
  const list = page.getByRole('region', { name: 'Horarios' })
  await expect(list.getByRole('listitem').filter({ hasText: 'Tu negocio' })).toContainText('Domingo')
  await expect(list.getByRole('listitem').filter({ hasText: 'Ana' })).toContainText('09:00–13:00 y 15:00–19:00')
  await expect(list.getByRole('listitem').filter({ hasText: 'Luis' })).toContainText('Sin horario')
})

test('a split shift: errors are named first; Monday is copied; midnight goes as 24:00', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('button', { name: 'Editar horario de Luis' }).click()
  const add = page.getByRole('button', { name: 'Agregar bloque el lunes' })
  await add.click()
  await add.click()
  await page.getByLabel('Lunes, bloque 1: desde').fill('09:00')
  await page.getByLabel('Lunes, bloque 1: hasta').fill('13:00')
  await page.getByRole('button', { name: 'Guardar horario' }).click()
  await expect(page.getByText('Completa la hora de inicio y de fin.')).toBeVisible()
  await expect(page.getByLabel('Lunes, bloque 1: desde')).toBeFocused()
  await page.getByLabel('Lunes, bloque 2: desde').fill('12:00')
  await page.getByLabel('Lunes, bloque 2: hasta').fill('00:00')
  await page.getByRole('button', { name: 'Guardar horario' }).click()
  await expect(page.getByText('Los bloques se cruzan.')).toBeVisible()
  expect(writes).toEqual([])
  await page.getByLabel('Lunes, bloque 2: desde').fill('15:00')
  await page.getByRole('button', { name: 'Copiar el lunes hasta el viernes' }).click()
  await page.getByRole('button', { name: 'Quitar bloque 1 del viernes' }).click()
  await page.getByRole('button', { name: 'Guardar horario' }).click()
  await expect(page.getByText('Guardaste el horario de Luis.')).toBeVisible()
  const day = (weekday: number) => [{ weekday, start: '09:00', end: '13:00' }, { weekday, start: '15:00', end: '24:00' }]
  expect(writes).toEqual([{ path: 'professionals/p2/schedule', blocks: [...day(1), ...day(2), ...day(3), ...day(4), day(5)[1]] }])
})

test('a professional starts from the opening hours', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('button', { name: 'Editar horario de Luis' }).click()
  await page.getByRole('button', { name: 'Usar el horario del negocio' }).click()
  await page.getByRole('button', { name: 'Guardar horario' }).click()
  await expect(page.getByText('Guardaste el horario de Luis.')).toBeVisible()
  expect(writes).toEqual([{ path: 'professionals/p2/schedule', blocks: opening }])
})

test('a cut that leaves someone outside says who and when, and keeps the form', async ({ page }) => {
  const writes = await open(page, { answer: route => json(route, { statusCode: 409, data: { code: 'professionals_outside', message: 'x', weekdays: [], professionals: [{ id: 'p1', name: 'Ana', weekdays: [0, 1] }] } }, 409) })
  await page.getByRole('button', { name: 'Editar horario de tu negocio' }).click()
  await page.getByRole('button', { name: 'Quitar bloque 1 del lunes' }).click()
  await page.getByRole('button', { name: 'Guardar horario' }).click()
  await expect(page.getByRole('alert')).toContainText('Ana (lunes, domingo)')
  await expect(page.getByLabel('Martes, bloque 1: desde')).toHaveValue('09:00')
  expect(writes).toEqual([{ path: 'schedule', blocks: opening.slice(1) }])
})

test('a professional reads their hours without write buttons', async ({ page }) => {
  await open(page, { role: 'profesional' })
  await expect(page.getByRole('button', { name: /^Editar horario/ })).toHaveCount(0)
})

test('the editor fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await open(page)
  await page.getByRole('button', { name: 'Editar horario de Ana' }).click()
  await expect(page.getByLabel('Lunes, bloque 2: hasta')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})
