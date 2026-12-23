// Vertical template editor (SA-13): plain text lines to and from the template's lists. The API checks every field
// again and names it in its message; this only shapes what staff type.
import type { TemplateContentView } from '@saas/shared'

type Field = TemplateContentView['fields'][number]
type Service = TemplateContentView['services'][number]

export const FIELD_ENTITY_LABELS: Record<Field['entity'], string> = { client: 'cliente', service: 'servicio', appointment: 'cita' }
export const FIELD_TYPE_LABELS: Record<Field['type'], string> = { text: 'texto', number: 'número', date: 'fecha', list: 'lista', file: 'archivo', consent: 'consentimiento' }
export const MESSAGE_KIND_LABELS = { confirmation: 'Confirmación', reminder: 'Recordatorio', cancellation: 'Cancelación', rescheduled: 'Cambio de horario' } as const
export const TERM_LABELS = { professional: 'Profesional', client: 'Cliente', appointment: 'Cita', service: 'Servicio' } as const

// A `|` (between columns) or a `,` (between options) inside a value is written `\|` or `\,`, and a backslash
// right before one of them, or before another backslash, as `\\`. Any other backslash is kept as typed.
const ESCAPED = /\\([\\|,])/g
const escape = (v: string, separators: '|' | '|,') => v.replace(separators === '|' ? /[\\|]/g : /[\\|,]/g, (c) => `\\${c}`)
const unescape = (v: string) => v.replace(ESCAPED, '$1').trim()
/** Splits on `separator` where it is not escaped, keeping the escapes in each part. */
function splitRaw(line: string, separator: string) {
  const parts: string[] = []
  let current = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (c === '\\' && (line[i + 1] === '|' || line[i + 1] === ',' || line[i + 1] === '\\')) current += c + line[++i]
    else if (c === separator) {
      parts.push(current)
      current = ''
    } else current += c
  }
  parts.push(current)
  return parts
}
const columns = (line: string) => splitRaw(line, '|')

const byLabel = <T extends string>(labels: Record<T, string>, value: string) => (Object.keys(labels) as T[]).find((k) => labels[k] === value.trim().toLowerCase() || k === value.trim())

/** "Corte | 30 | 8.00" per line: name, minutes and an optional price in the currency's main unit. */
export function servicesToText(services: Service[]) {
  return services.map((s) => [escape(s.name, '|'), s.durationMin, ...(s.priceCents === null ? [] : [(s.priceCents / 100).toFixed(2)])].join(' | ')).join('\n')
}

/** Parses services; `errors` names each line that cannot be read. */
export function parseServices(text: string): { services: Service[]; errors: string[] } {
  const services: Service[] = []
  const errors: string[] = []
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    const raw = columns(line)
    const [name = '', minutes = '', price = ''] = raw.map(unescape)
    const durationMin = /^\d+$/.test(minutes) ? Number(minutes) : Number.NaN
    const cents = price === '' ? null : /^\d+([.,]\d{1,2})?$/.test(price) ? Math.round(Number(price.replace(',', '.')) * 100) : Number.NaN
    // More columns than expected: something typed would be dropped, so the line is refused instead.
    if (raw.length > 3 || !name || Number.isNaN(durationMin) || (cents !== null && Number.isNaN(cents))) errors.push(`línea ${i + 1}`)
    else services.push({ name, durationMin, priceCents: cents })
  })
  return { services, errors }
}

/** "clave | Etiqueta | cliente | lista | sí | Opción 1, Opción 2" per line. */
export function fieldsToText(fields: Field[]) {
  return fields
    .map((f) =>
      [f.key, escape(f.label, '|'), FIELD_ENTITY_LABELS[f.entity], FIELD_TYPE_LABELS[f.type], f.required ? 'sí' : 'no', ...(f.options?.length ? [f.options.map((o) => escape(o, '|,')).join(', ')] : [])].join(' | '),
    )
    .join('\n')
}

export function parseFields(text: string): { fields: Field[]; errors: string[] } {
  const fields: Field[] = []
  const errors: string[] = []
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    const raw = columns(line)
    const [key = '', label = '', entity = '', type = '', required = ''] = raw.map(unescape)
    // Options keep their escapes until they are split on commas.
    const options = raw[5] ?? ''
    const e = byLabel(FIELD_ENTITY_LABELS, entity)
    const t = byLabel(FIELD_TYPE_LABELS, type)
    const r = ['sí', 'si', 'no'].includes(required.toLowerCase()) ? required.toLowerCase() !== 'no' : undefined
    // Options on a field that is not a list would be dropped: the line is refused instead.
    if (raw.length > 6 || !key || !label || !e || !t || r === undefined || (t !== 'list' && unescape(raw[5] ?? ''))) {
      errors.push(`línea ${i + 1}`)
      return
    }
    const field: Field = { key, label, entity: e, type: t, required: r }
    if (t === 'list') field.options = splitRaw(options, ',').map(unescape).filter(Boolean)
    fields.push(field)
  })
  return { fields, errors }
}

/** "24, 2" -> [24, 2]; NaN marks a value that is not a whole number. */
export const parseHours = (text: string) => text.split(',').map((h) => h.trim()).filter(Boolean).map((h) => (/^\d+$/.test(h) ? Number(h) : Number.NaN))

export function minutesText(min: number) {
  if (min % (60 * 24) === 0 && min >= 60 * 24) return `${min / (60 * 24)} ${min === 60 * 24 ? 'día' : 'días'}`
  if (min % 60 === 0 && min >= 60) return `${min / 60} ${min === 60 ? 'hora' : 'horas'}`
  return `${min} min`
}

/** Variables a message can use (SA-15), with the sample values the previews show. */
export const MESSAGE_SAMPLE: Record<string, string> = {
  cliente: 'Ana',
  servicio: 'Corte de cabello',
  fecha: '12 de marzo',
  hora: '10:30',
  profesional: 'Luis',
  link_gestion: 'https://reservas.example/c/abc123',
}

/** A message with the sample values in place of its variables, for previews only (the API sends the real ones). */
// Own keys only: a name every object has (constructor, toString) is not a variable.
export const renderSample = (text: string) => text.replace(/\{([a-z_A-Z]+)\}/g, (whole, name: string) => (Object.hasOwn(MESSAGE_SAMPLE, name) ? MESSAGE_SAMPLE[name]! : whole))
