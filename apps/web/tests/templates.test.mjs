import assert from 'node:assert/strict'
import test from 'node:test'
import { fieldsToText, parseFields, parseHours, parseServices, servicesToText } from '../app/utils/templates.ts'

test('fields survive the editor unchanged, separators inside a label or option included', () => {
  const fields = [
    { key: 'seguro', label: 'Seguro | tipo', entity: 'client', type: 'list', required: true, options: ['Privado, con copago', 'IESS', 'a\\b'] },
    { key: 'notas', label: 'Notas', entity: 'appointment', type: 'text', required: false },
  ]
  assert.deepEqual(parseFields(fieldsToText(fields)), { fields, errors: [] })
})

test('services survive the editor unchanged; a price is optional', () => {
  const services = [
    { name: 'Corte | barba', durationMin: 30, priceCents: 800 },
    { name: 'Consulta', durationMin: 20, priceCents: null },
  ]
  assert.equal(servicesToText(services), 'Corte \\| barba | 30 | 8.00\nConsulta | 20')
  assert.deepEqual(parseServices(servicesToText(services)), { services, errors: [] })
})

test('lines that cannot be read are named; Spanish words map to the API values', () => {
  assert.deepEqual(parseServices('Corte | treinta\n\nBarba | 20 | 5,50').errors, ['línea 1'])
  assert.deepEqual(parseServices('Barba | 20 | 5,50').services, [{ name: 'Barba', durationMin: 20, priceCents: 550 }])
  const { fields, errors } = parseFields('cedula | Cédula | cliente | texto | sí\nx | y | mascota | texto | no')
  assert.deepEqual(fields, [{ key: 'cedula', label: 'Cédula', entity: 'client', type: 'text', required: true }])
  assert.deepEqual(errors, ['línea 2'])
  assert.deepEqual(parseHours('24, 2'), [24, 2])
  assert.ok(Number.isNaN(parseHours('24, dos')[1]))
})
