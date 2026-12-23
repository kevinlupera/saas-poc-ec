import assert from 'node:assert/strict'
import { test } from 'node:test'
import { barberia } from './template.fixture.ts'
import { InvalidTemplateError, validateTemplateContent, validateTemplateIdentity } from './template.ts'

const without = (over: Record<string, unknown>) => ({ ...barberia, ...over })

test('a valid template passes, trimmed; modules sorted and unique; reminders largest first and unique', () => {
  const content = validateTemplateContent(
    without({
      services: [{ name: ' Corte ', durationMin: 30, priceCents: null }],
      modules: ['waitlist', 'api-access', 'waitlist'],
      policies: { ...barberia.policies, reminderHoursBefore: [2, 24, 2] },
      messages: { reminder: ' Hola {cliente}, {servicio} {fecha} {hora} {profesional} {link_gestion} ' },
    }),
  )
  assert.equal(content.services[0]!.name, 'Corte')
  assert.equal(content.services[0]!.priceCents, null)
  assert.deepEqual(content.modules, ['api-access', 'waitlist'])
  assert.deepEqual(content.policies.reminderHoursBefore, [24, 2])
  assert.deepEqual(content.messages, { reminder: 'Hola {cliente}, {servicio} {fecha} {hora} {profesional} {link_gestion}' })
})

test('each part is checked and the message names the field', () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ terminology: { ...barberia.terminology, client: { singular: '', plural: 'x' } } }, /terminology\.client\.singular/],
    [{ terminology: undefined }, /terminology/],
    [{ services: [{ name: 'Corte', durationMin: 2, priceCents: 0 }] }, /services\[0\]\.durationMin/],
    [{ services: [{ name: 'Corte', durationMin: 30, priceCents: -1 }] }, /services\[0\]\.priceCents/],
    [{ fields: [{ key: 'A B', label: 'x', entity: 'client', type: 'text', required: false }] }, /fields\[0\]\.key/],
    [{ fields: [{ key: 'ab', label: 'x', entity: 'pet', type: 'text', required: false }] }, /fields\[0\]\.entity/],
    [{ fields: [{ key: 'ab', label: 'x', entity: 'client', type: 'list', required: false, options: [] }] }, /options/],
    [{ fields: [barberia.fields[0], barberia.fields[0]] }, /repeated/],
    [{ policies: { ...barberia.policies, manualApproval: 'no' } }, /manualApproval/],
    [{ policies: { ...barberia.policies, slotIntervalMin: 1 } }, /slotIntervalMin/],
    [{ modules: ['Bad Key'] }, /modules/],
    [{ messages: { birthday: 'x' } }, /unknown kind birthday/],
    [{ messages: { reminder: '' } }, /messages\.reminder/],
    [{ messages: { reminder: 'Hola {nombre}, a las {hora}' } }, /messages\.reminder: unknown variable \{nombre\}/],
    [{ messages: { reminder: 'Hola {cliente, a las {hora}' } }, /messages\.reminder/],
    [{ messages: { reminder: 'Hola {{cliente}}' } }, /messages\.reminder/],
    [{ messages: { confirmation: 'Listo}' } }, /messages\.confirmation: a \{ or \} without its pair/],
  ]
  for (const [over, message] of cases) assert.throws(() => validateTemplateContent(without(over)), (e: unknown) => e instanceof InvalidTemplateError && message.test(e.message), String(message))
  assert.throws(() => validateTemplateContent(null), InvalidTemplateError)
})

test('a list field keeps its options; other fields have none', () => {
  const content = validateTemplateContent(
    without({ fields: [{ key: 'seguro', label: 'Seguro', entity: 'client', type: 'list', required: true, options: [' IESS ', 'Privado'], extra: 1 }] }),
  )
  assert.deepEqual(content.fields, [{ key: 'seguro', label: 'Seguro', entity: 'client', type: 'list', required: true, options: ['IESS', 'Privado'] }])
})

test('identity: the key is the business type', () => {
  assert.deepEqual(validateTemplateIdentity({ key: 'barberia', name: ' Barbería ' }), { key: 'barberia', name: 'Barbería' })
  assert.throws(() => validateTemplateIdentity({ key: 'Barbería', name: 'x' }), InvalidTemplateError)
  assert.throws(() => validateTemplateIdentity({ key: 'barberia', name: '' }), InvalidTemplateError)
})
