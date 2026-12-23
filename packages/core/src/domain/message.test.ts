import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidMessageError, pickMessageBody, renderMessage, validateDefaultMessage, validateMessageText, type DefaultMessage } from './message.ts'

test('every variable is accepted; an unknown one or a lone brace is refused with the field', () => {
  assert.equal(validateMessageText(' Hola {cliente}: {servicio} el {fecha} a las {hora} con {profesional}. {link_gestion} ', 'body', 1000), 'Hola {cliente}: {servicio} el {fecha} a las {hora} con {profesional}. {link_gestion}')
  assert.throws(() => validateMessageText('Hola {nombre}', 'body', 1000), /body: unknown variable \{nombre\}/)
  assert.throws(() => validateMessageText('Hola {cliente', 'body', 1000), /body: a \{ or \} without its pair/)
  assert.throws(() => validateMessageText('Hola {{cliente}}', 'body', 1000), InvalidMessageError)
  assert.throws(() => validateMessageText('', 'subject', 150), /subject must have 1 to 150/)
  assert.throws(() => validateMessageText('x'.repeat(151), 'subject', 150), InvalidMessageError)
})

test('a default message names a known kind and language', () => {
  assert.deepEqual(validateDefaultMessage({ kind: 'reminder', locale: 'en', subject: ' Reminder ', body: 'See you at {hora}' }), {
    kind: 'reminder',
    locale: 'en',
    subject: 'Reminder',
    body: 'See you at {hora}',
  })
  assert.throws(() => validateDefaultMessage({ kind: 'birthday', locale: 'es', subject: 'x', body: 'x' }), /kind/)
  assert.throws(() => validateDefaultMessage({ kind: 'reminder', locale: 'fr', subject: 'x', body: 'x' }), /locale/)
})

test('rendering fills the variables, and leaves out one with no value', () => {
  assert.equal(renderMessage('Hola {cliente}, {servicio} a las {hora}.', { cliente: 'Ana', servicio: 'Corte' }), 'Hola Ana, Corte a las .')
  assert.equal(renderMessage('{cliente} {cliente}', { cliente: 'Ana' }), 'Ana Ana')
})

test('the business wording wins, then the template (Spanish only), then the platform default', () => {
  const defaults: DefaultMessage[] = [
    { kind: 'reminder', locale: 'es', subject: 's', body: 'por defecto' },
    { kind: 'reminder', locale: 'en', subject: 's', body: 'default' },
  ]
  const template = { reminder: 'de la plantilla' }
  assert.equal(pickMessageBody({ kind: 'reminder', locale: 'es', business: 'del negocio', template, defaults }), 'del negocio')
  assert.equal(pickMessageBody({ kind: 'reminder', locale: 'es', template, defaults }), 'de la plantilla')
  assert.equal(pickMessageBody({ kind: 'reminder', locale: 'en', template, defaults }), 'default')
  assert.equal(pickMessageBody({ kind: 'reminder', locale: 'es', defaults }), 'por defecto')
  assert.equal(pickMessageBody({ kind: 'confirmation', locale: 'es', defaults }), undefined)
})
