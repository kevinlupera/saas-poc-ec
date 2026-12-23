// Vertical template editor (SA-13): plain text lines to and from the template's lists. The API checks every field
// again and names it in its message; this only shapes what staff type.
import type { TemplateContentView } from '@saas/shared'

type Field = TemplateContentView['fields'][number]
type Service = TemplateContentView['services'][number]

export const FIELD_ENTITY_LABELS: Record<Field['entity'], string> = { client: 'cliente', service: 'servicio', appointment: 'cita' }
export const FIELD_TYPE_LABELS: Record<Field['type'], string> = { text: 'texto', number: 'número', date: 'fecha', list: 'lista', file: 'archivo', consent: 'consentimiento' }
export const MESSAGE_KIND_LABELS = { confirmation: 'Confirmación', reminder: 'Recordatorio', cancellation: 'Cancelación', rescheduled: 'Cambio de horario' } as const
export const TERM_LABELS = { professional: 'Profesional', client: 'Cliente', appointment: 'Cita', service: 'Servicio' } as const

const byLabel = <T extends string>(labels: Record<T, string>, value: string) => (Object.keys(labels) as T[]).find((k) => labels[k] === value.trim().toLowerCase() || k === value.trim())

/** "Corte | 30 | 8.00" per line: name, minutes and an optional price in the currency's main unit. */
export function servicesToText(services: Service[]) {
  return services.map((s) => [s.name, s.durationMin, s.priceCents === null ? '' : (s.priceCents / 100).toFixed(2)].join(' | ').replace(/ \| $/, '')).join('\n')
}

/** Parses services; `errors` names each line that cannot be read. */
export function parseServices(text: string): { services: Service[]; errors: string[] } {
  const services: Service[] = []
  const errors: string[] = []
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    const [name = '', minutes = '', price = ''] = line.split('|').map((p) => p.trim())
    const durationMin = /^\d+$/.test(minutes) ? Number(minutes) : Number.NaN
    const cents = price === '' ? null : /^\d+([.,]\d{1,2})?$/.test(price) ? Math.round(Number(price.replace(',', '.')) * 100) : Number.NaN
    if (!name || Number.isNaN(durationMin) || (cents !== null && Number.isNaN(cents))) errors.push(`línea ${i + 1}`)
    else services.push({ name, durationMin, priceCents: cents })
  })
  return { services, errors }
}

/** "clave | Etiqueta | cliente | lista | sí | Opción 1, Opción 2" per line. */
export function fieldsToText(fields: Field[]) {
  return fields
    .map((f) => [f.key, f.label, FIELD_ENTITY_LABELS[f.entity], FIELD_TYPE_LABELS[f.type], f.required ? 'sí' : 'no', ...(f.options?.length ? [f.options.join(', ')] : [])].join(' | '))
    .join('\n')
}

export function parseFields(text: string): { fields: Field[]; errors: string[] } {
  const fields: Field[] = []
  const errors: string[] = []
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    const [key = '', label = '', entity = '', type = '', required = '', options = ''] = line.split('|').map((p) => p.trim())
    const e = byLabel(FIELD_ENTITY_LABELS, entity)
    const t = byLabel(FIELD_TYPE_LABELS, type)
    const r = ['sí', 'si', 'no'].includes(required.toLowerCase()) ? required.toLowerCase() !== 'no' : undefined
    if (!key || !label || !e || !t || r === undefined) {
      errors.push(`línea ${i + 1}`)
      return
    }
    const field: Field = { key, label, entity: e, type: t, required: r }
    if (t === 'list') field.options = options.split(',').map((o) => o.trim()).filter(Boolean)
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
