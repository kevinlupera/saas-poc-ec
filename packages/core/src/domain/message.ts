// Messages to clients (SA-15): the platform's default texts in Spanish and English, with variables. A template
// (SA-13) may word a message for its vertical, and a business (NA-33) its own; the default is what is left.

/** Moments a client gets a message. */
export const MESSAGE_KINDS = ['confirmation', 'reminder', 'cancellation', 'rescheduled'] as const
export type MessageKind = (typeof MESSAGE_KINDS)[number]

/** Languages of the default messages. A business's language (NA-03) picks one; Spanish is the platform default. */
export const MESSAGE_LOCALES = ['es', 'en'] as const
export type MessageLocale = (typeof MESSAGE_LOCALES)[number]

/** Variables a message can use, written as `{cliente}`. Any other `{...}` would reach clients as typed. */
export const MESSAGE_VARIABLES = ['cliente', 'servicio', 'fecha', 'hora', 'profesional', 'link_gestion'] as const
export type MessageVariable = (typeof MESSAGE_VARIABLES)[number]

/** A default message: `subject` for email, `body` for every channel. */
export interface DefaultMessage {
  kind: MessageKind
  locale: MessageLocale
  subject: string
  body: string
}

export class InvalidMessageError extends Error {
  override readonly name = 'InvalidMessageError'
}

/**
 * Checks a message text: 1 to `max` characters, only known variables, no brace without its pair. `field` names it in
 * the error. Returns it trimmed. `onError` builds the error, so a template can report its own error type.
 */
export function validateMessageText(value: unknown, field: string, max: number, onError: (message: string) => Error = (m) => new InvalidMessageError(m)): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > max) throw onError(`${field} must have 1 to ${max} characters`)
  const unknown = [...text.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!).filter((v) => !(MESSAGE_VARIABLES as readonly string[]).includes(v))
  if (unknown.length) throw onError(`${field}: unknown variable {${unknown[0]}}; use ${MESSAGE_VARIABLES.map((v) => `{${v}}`).join(', ')}`)
  // A brace left over once the variables are out ("{cliente" or "{{hora}}") would reach clients as typed.
  if (/[{}]/.test(text.replace(/\{[a-z_]+\}/g, ''))) throw onError(`${field}: a { or } without its pair; write variables as {cliente}`)
  return text
}

/** Checks one default message. Throws `InvalidMessageError`. */
export function validateDefaultMessage(input: { kind: unknown; locale: unknown; subject: unknown; body: unknown }): DefaultMessage {
  if (!MESSAGE_KINDS.includes(input.kind as MessageKind)) throw new InvalidMessageError(`kind must be one of ${MESSAGE_KINDS.join(', ')}`)
  if (!MESSAGE_LOCALES.includes(input.locale as MessageLocale)) throw new InvalidMessageError(`locale must be one of ${MESSAGE_LOCALES.join(', ')}`)
  return {
    kind: input.kind as MessageKind,
    locale: input.locale as MessageLocale,
    subject: validateMessageText(input.subject, 'subject', 150),
    body: validateMessageText(input.body, 'body', 1000),
  }
}

/** Fills a message's variables. A variable with no value is left out rather than shown as `{name}`. */
export function renderMessage(text: string, values: Partial<Record<MessageVariable, string>>): string {
  return text.replace(/\{([a-z_]+)\}/g, (whole, name: string) => ((MESSAGE_VARIABLES as readonly string[]).includes(name) ? (values[name as MessageVariable] ?? '') : whole))
}

/**
 * The text a business sends for one kind: its own wording (NA-33) first, then its template's (SA-13, written in
 * Spanish, so only for `es`), then the platform default (SA-15).
 */
export function pickMessageBody(input: { kind: MessageKind; locale: MessageLocale; business?: string; template?: Partial<Record<MessageKind, string>>; defaults: DefaultMessage[] }): string | undefined {
  if (input.business) return input.business
  if (input.locale === 'es' && input.template?.[input.kind]) return input.template[input.kind]
  return input.defaults.find((d) => d.kind === input.kind && d.locale === input.locale)?.body
}

export class MessageNotFoundError extends Error {
  override readonly name = 'MessageNotFoundError'
}
