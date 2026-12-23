import assert from 'node:assert/strict'
import test from 'node:test'
import { fieldsToText, parseFields, parseHours, parseServices, servicesToText } from '../app/utils/templates.ts'

test('fields survive the editor unchanged, separators inside a label or option included', () => {
  const fields = [
    { key: 'seguro', label: 'Seguro | tipo, plan', entity: 'client', type: 'list', required: true, options: ['Privado, con copago', 'IESS', 'a\\b | c'] },
    { key: 'notas', label: 'Notas', entity: 'appointment', type: 'text', required: false },
    { key: 'plan', label: 'Plan\\,x', entity: 'client', type: 'list', required: true, options: ['A\\', 'B'] },
  ]
  assert.deepEqual(parseFields(fieldsToText(fields)), { fields, errors: [] })
})

test('services survive the editor unchanged; a price is optional', () => {
  const services = [
    { name: 'Corte | barba, cejas', durationMin: 30, priceCents: 800 },
    { name: 'Corte\\Barba', durationMin: 25, priceCents: 700 },
    { name: 'Corte\\,Barba', durationMin: 25, priceCents: null },
    { name: 'Consulta', durationMin: 20, priceCents: null },
  ]
  assert.equal(servicesToText(services), 'Corte \\| barba, cejas | 30 | 8.00\nCorte\\\\Barba | 25 | 7.00\nCorte\\\\,Barba | 25\nConsulta | 20')
  assert.deepEqual(parseServices(servicesToText(services)), { services, errors: [] })
})

test('lines that cannot be read are named; Spanish words map to the API values', () => {
  assert.deepEqual(parseServices('Corte | treinta\n\nBarba | 20 | 5,50').errors, ['línea 1'])
  assert.deepEqual(parseServices('Barba | 20 | 5,50').services, [{ name: 'Barba', durationMin: 20, priceCents: 550 }])
  const { fields, errors } = parseFields('cedula | Cédula | cliente | texto | sí\nx | y | mascota | texto | no')
  assert.deepEqual(fields, [{ key: 'cedula', label: 'Cédula', entity: 'client', type: 'text', required: true }])
  assert.deepEqual(errors, ['línea 2'])
  // Extra columns would drop what was typed: the line is refused.
  assert.deepEqual(parseFields('seguro | Seguro | cliente | lista | no | Privado | IESS').errors, ['línea 1'])
  assert.deepEqual(parseServices('Corte | 30 | 8 | 10').errors, ['línea 1'])
  assert.deepEqual(parseFields('notas | Notas | cliente | texto | no | a, b').errors, ['línea 1'])
  // A backslash typed by hand before any other letter stays.
  assert.equal(parseServices('Corte\\Barba | 25').services[0].name, 'Corte\\Barba')
  assert.deepEqual(parseHours('24, 2'), [24, 2])
  assert.ok(Number.isNaN(parseHours('24, dos')[1]))
})

test('a refused template save quotes the field the API names; other screens keep the generic text', async () => {
  const { platformErrorMessage } = await import('../app/utils/platform.ts')
  const refused = { status: 400, data: { message: 'services[0].durationMin must be a whole number from 5 to 1440' } }
  assert.match(platformErrorMessage(refused, undefined, true), /services\[0\]\.durationMin/)
  assert.equal(platformErrorMessage(refused), 'Revisa los datos: hay un campo vacío o fuera de rango.')
  assert.equal(platformErrorMessage({ status: 400 }, undefined, true), 'Revisa los datos: hay un campo vacío o fuera de rango.')
})

test('message previews fill every variable with a sample, and leave an unknown one as typed', async () => {
  const { renderSample } = await import('../app/utils/templates.ts')
  assert.equal(renderSample('{cliente} {servicio} {fecha} {hora} {profesional} {link_gestion}'), 'Ana Corte de cabello 12 de marzo 10:30 Luis https://reservas.example/c/abc123')
  assert.equal(renderSample('Hola {nombre}'), 'Hola {nombre}')
  assert.equal(renderSample('Hola {constructor} {toString}'), 'Hola {constructor} {toString}')
})

test('an owner email that was not confirmed: ask first only when a new link would void the earlier one', async () => {
  const { ownerEmailUncertainAdvice } = await import('../app/utils/platform.ts')
  assert.match(ownerEmailUncertainAdvice(false), /anula el enlace anterior/)
  assert.doesNotMatch(ownerEmailUncertainAdvice(true), /anula|Pregúntale/)
})
