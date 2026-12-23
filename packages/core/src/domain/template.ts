// Vertical templates (SA-13): the starting configuration of a type of business (barbería, consultorio...). A
// template only gives initial values; the business can change everything afterwards. Templates are versioned like
// plans: publishing a version never changes a business created from an older one.

import { MODULE_KEY } from './plan.ts'

/** The template key is the business type (`tenant_account.vertical`): same shape as a plan code. */
export const TEMPLATE_KEY = MODULE_KEY

/** Labels a business shows instead of the generic words. */
export const TERMS = ['professional', 'client', 'appointment', 'service'] as const
export type TermKey = (typeof TERMS)[number]
export type Terminology = Record<TermKey, { singular: string; plural: string }>

export interface SampleService {
  name: string
  durationMin: number
  /** In the smallest unit of the business's currency; null when the template sets no price. */
  priceCents: number | null
}

export const FIELD_ENTITIES = ['client', 'service', 'appointment'] as const
export const FIELD_TYPES = ['text', 'number', 'date', 'list', 'file', 'consent'] as const

/** An extra piece of data the business asks for. */
export interface CustomField {
  /** Stable key, unique within the template: lower case letters, digits and dashes. */
  key: string
  label: string
  entity: (typeof FIELD_ENTITIES)[number]
  type: (typeof FIELD_TYPES)[number]
  required: boolean
  /** Choices of a `list` field. */
  options?: string[]
}

/** Booking rules a new business starts with. */
export interface TemplatePolicies {
  /** Minimum notice before a booking, in minutes. */
  minNoticeMin: number
  /** How far ahead clients can book, in days. */
  maxAdvanceDays: number
  /** Every how many minutes a slot starts. */
  slotIntervalMin: number
  manualApproval: boolean
  /** Clients can cancel up to this many hours before. */
  cancellationNoticeHours: number
  /** An appointment becomes a no-show this many minutes after it starts. */
  noShowAfterMin: number
  /** Reminders, in hours before the appointment, largest first. */
  reminderHoursBefore: number[]
}

/** Messages to clients, by moment. SA-15 gives the platform defaults; a template may word them for its vertical. */
export const MESSAGE_KINDS = ['confirmation', 'reminder', 'cancellation', 'rescheduled'] as const
export type MessageKind = (typeof MESSAGE_KINDS)[number]
/** Variables a message can use (SA-15), written as `{cliente}`. Any other `{...}` would reach clients as typed. */
export const MESSAGE_VARIABLES = ['cliente', 'servicio', 'fecha', 'hora', 'profesional', 'link_gestion'] as const

export interface TemplateContent {
  terminology: Terminology
  services: SampleService[]
  fields: CustomField[]
  policies: TemplatePolicies
  /** Module keys a business of this type starts with, within what its plan allows. */
  modules: string[]
  /** Only the kinds the template words differently; the rest use the platform defaults. */
  messages: Partial<Record<MessageKind, string>>
}

export interface TemplateVersion {
  id: string
  version: number
  content: TemplateContent
  createdAt: Date
}

export interface Template {
  id: string
  key: string
  name: string
  current: TemplateVersion
  /** Businesses created from the current version, and from an older one (they keep theirs). */
  businesses: { current: number; outdated: number }
}

export class InvalidTemplateError extends Error {
  override readonly name = 'InvalidTemplateError'
}
export class TemplateNotFoundError extends Error {
  override readonly name = 'TemplateNotFoundError'
}
export class TemplateKeyTakenError extends Error {
  override readonly name = 'TemplateKeyTakenError'
}
/** Someone published another version since the editor opened this one: publishing would drop their change. */
export class TemplateVersionConflictError extends Error {
  override readonly name = 'TemplateVersionConflictError'
  readonly code = 'template_version_stale' as const
  constructor() {
    super('Another version was published since this one was opened: reload it and apply the change again')
  }
}

const LIMITS = { services: 30, fields: 30, options: 30, reminders: 5, message: 1000 }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const text = (value: unknown, field: string, max: number) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v || v.length > max) throw new InvalidTemplateError(`${field} must have 1 to ${max} characters`)
  return v
}

const whole = (value: unknown, field: string, min: number, max: number) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new InvalidTemplateError(`${field} must be a whole number from ${min} to ${max}`)
  }
  return value
}

const flag = (value: unknown, field: string) => {
  if (typeof value !== 'boolean') throw new InvalidTemplateError(`${field} must be true or false`)
  return value
}

const list = (value: unknown, field: string, max: number) => {
  if (!Array.isArray(value) || value.length > max) throw new InvalidTemplateError(`${field} must be a list of at most ${max}`)
  return value as unknown[]
}

/** Checks and normalizes a template's content (text trimmed, modules sorted and unique). Throws `InvalidTemplateError`. */
export function validateTemplateContent(input: unknown): TemplateContent {
  if (!isObject(input)) throw new InvalidTemplateError('content must be an object')

  if (!isObject(input.terminology)) throw new InvalidTemplateError('terminology must name professional, client, appointment and service')
  const terms = input.terminology
  const terminology = Object.fromEntries(
    TERMS.map((t) => {
      const term = terms[t]
      if (!isObject(term)) throw new InvalidTemplateError(`terminology.${t} must have singular and plural`)
      return [t, { singular: text(term.singular, `terminology.${t}.singular`, 40), plural: text(term.plural, `terminology.${t}.plural`, 40) }]
    }),
  ) as Terminology

  const services = list(input.services, 'services', LIMITS.services).map((s, i) => {
    if (!isObject(s)) throw new InvalidTemplateError(`services[${i}] must be an object`)
    return {
      name: text(s.name, `services[${i}].name`, 100),
      durationMin: whole(s.durationMin, `services[${i}].durationMin`, 5, 24 * 60),
      priceCents: s.priceCents === null || s.priceCents === undefined ? null : whole(s.priceCents, `services[${i}].priceCents`, 0, 2_147_483_647),
    }
  })

  const fields = list(input.fields, 'fields', LIMITS.fields).map((f, i): CustomField => {
    if (!isObject(f)) throw new InvalidTemplateError(`fields[${i}] must be an object`)
    if (typeof f.key !== 'string' || !TEMPLATE_KEY.test(f.key)) throw new InvalidTemplateError(`fields[${i}].key must be 2 to 40 lower case letters, digits or dashes`)
    if (!FIELD_ENTITIES.includes(f.entity as CustomField['entity'])) throw new InvalidTemplateError(`fields[${i}].entity must be one of ${FIELD_ENTITIES.join(', ')}`)
    if (!FIELD_TYPES.includes(f.type as CustomField['type'])) throw new InvalidTemplateError(`fields[${i}].type must be one of ${FIELD_TYPES.join(', ')}`)
    const field: CustomField = {
      key: f.key,
      label: text(f.label, `fields[${i}].label`, 100),
      entity: f.entity as CustomField['entity'],
      type: f.type as CustomField['type'],
      required: flag(f.required, `fields[${i}].required`),
    }
    if (field.type === 'list') {
      const options = list(f.options, `fields[${i}].options`, LIMITS.options).map((o, j) => text(o, `fields[${i}].options[${j}]`, 100))
      if (!options.length) throw new InvalidTemplateError(`fields[${i}].options must list at least one choice`)
      field.options = options
    }
    return field
  })
  const keys = fields.map((f) => f.key)
  const repeated = keys.find((k, i) => keys.indexOf(k) !== i)
  if (repeated) throw new InvalidTemplateError(`fields: the key ${repeated} is repeated`)

  if (!isObject(input.policies)) throw new InvalidTemplateError('policies must be an object')
  const p = input.policies
  const reminders = list(p.reminderHoursBefore, 'policies.reminderHoursBefore', LIMITS.reminders).map((h, i) => whole(h, `policies.reminderHoursBefore[${i}]`, 1, 24 * 14))
  const policies: TemplatePolicies = {
    minNoticeMin: whole(p.minNoticeMin, 'policies.minNoticeMin', 0, 60 * 24 * 30),
    maxAdvanceDays: whole(p.maxAdvanceDays, 'policies.maxAdvanceDays', 1, 365),
    slotIntervalMin: whole(p.slotIntervalMin, 'policies.slotIntervalMin', 5, 240),
    manualApproval: flag(p.manualApproval, 'policies.manualApproval'),
    cancellationNoticeHours: whole(p.cancellationNoticeHours, 'policies.cancellationNoticeHours', 0, 24 * 14),
    noShowAfterMin: whole(p.noShowAfterMin, 'policies.noShowAfterMin', 0, 240),
    reminderHoursBefore: [...new Set(reminders)].sort((a, b) => b - a),
  }

  const modules = list(input.modules, 'modules', 50).map((m) => {
    if (typeof m !== 'string' || !MODULE_KEY.test(m)) throw new InvalidTemplateError('modules must be module keys')
    return m
  })

  if (!isObject(input.messages)) throw new InvalidTemplateError('messages must be an object')
  const messages: TemplateContent['messages'] = {}
  for (const [kind, value] of Object.entries(input.messages)) {
    if (!MESSAGE_KINDS.includes(kind as MessageKind)) throw new InvalidTemplateError(`messages: unknown kind ${kind}; use ${MESSAGE_KINDS.join(', ')}`)
    const message = text(value, `messages.${kind}`, LIMITS.message)
    const unknown = [...message.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!).filter((v) => !(MESSAGE_VARIABLES as readonly string[]).includes(v))
    if (unknown.length) throw new InvalidTemplateError(`messages.${kind}: unknown variable {${unknown[0]}}; use ${MESSAGE_VARIABLES.map((v) => `{${v}}`).join(', ')}`)
    // A brace left over once the variables are out ("{cliente" or "{{hora}}") would reach clients as typed.
    if (/[{}]/.test(message.replace(/\{[a-z_]+\}/g, ''))) throw new InvalidTemplateError(`messages.${kind}: a { or } without its pair; write variables as {cliente}`)
    messages[kind as MessageKind] = message
  }

  return { terminology, services, fields, policies, modules: [...new Set(modules)].sort(), messages }
}

/** Checks a template's key and name. Throws `InvalidTemplateError`. */
export function validateTemplateIdentity(input: { key: unknown; name: unknown }): { key: string; name: string } {
  if (typeof input.key !== 'string' || !TEMPLATE_KEY.test(input.key)) throw new InvalidTemplateError('key must be 2 to 40 lower case letters, digits and dashes (the business type, e.g. barberia)')
  return { key: input.key, name: text(input.name, 'name', 100) }
}
