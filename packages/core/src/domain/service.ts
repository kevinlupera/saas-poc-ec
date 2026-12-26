// The services a business sells (NA-06). Buffers occupy the agenda around an appointment and clients never see them.
// Postgres repeats the limits (checks on `service`); here they name the field.

export const PRICE_KINDS = ['fixed', 'from', 'free'] as const
/** `fixed` and `from` (a starting price) have an amount, in the smallest unit of the business's currency; `free` has none. */
export interface ServicePrice {
  kind: (typeof PRICE_KINDS)[number]
  amountCents: number | null
}

export interface NewService {
  name: string
  description: string | null
  category: string | null
  durationMin: number
  bufferBeforeMin: number
  bufferAfterMin: number
  /** Null while the business has not set one. */
  price: ServicePrice | null
  /** Only staff, keys and agents of the business can book it; never offered to clients. */
  hidden: boolean
}

export interface Service extends NewService {
  id: string
  /** Set while archived: not bookable, kept for the appointments that used it. */
  archivedAt: Date | null
}

export type ServiceChange = Partial<NewService> & { archived?: boolean }

export class InvalidServiceError extends Error {
  override readonly name = 'InvalidServiceError'
}
export class ServiceNotFoundError extends Error {
  override readonly name = 'ServiceNotFoundError'
}

const optionalText = (value: unknown, field: string, max: number) => {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string' || value.trim().length > max) throw new InvalidServiceError(`${field} must have at most ${max} characters`)
  return value.trim() || null
}

const requiredText = (value: unknown, field: string, max: number) => {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!v || v.length > max) throw new InvalidServiceError(`${field} must have 1 to ${max} characters`)
  return v
}

const whole = (value: unknown, field: string, min: number, max: number) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new InvalidServiceError(`${field} must be a whole number from ${min} to ${max}`)
  return value
}

const flag = (value: unknown, field: string) => {
  if (typeof value !== 'boolean') throw new InvalidServiceError(`${field} must be true or false`)
  return value
}

const priceOf = (value: unknown): ServicePrice | null => {
  if (value === null || value === undefined) return null
  const { kind, amountCents } = value as { kind?: unknown; amountCents?: unknown }
  if (!PRICE_KINDS.includes(kind as ServicePrice['kind'])) throw new InvalidServiceError(`price.kind must be one of ${PRICE_KINDS.join(', ')}`)
  if (kind === 'free') {
    if (amountCents !== null && amountCents !== undefined) throw new InvalidServiceError('price.amountCents must be left out of a free price')
    return { kind, amountCents: null }
  }
  return { kind: kind as ServicePrice['kind'], amountCents: whole(amountCents, 'price.amountCents', 0, 2_147_483_647) }
}

/** Checks and normalizes a new service. Throws `InvalidServiceError`. */
export function validateService(input: Record<string, unknown>): NewService {
  return {
    name: requiredText(input.name, 'name', 100),
    description: optionalText(input.description, 'description', 1000),
    category: optionalText(input.category, 'category', 50),
    durationMin: whole(input.durationMin, 'durationMin', 5, 24 * 60),
    bufferBeforeMin: whole(input.bufferBeforeMin ?? 0, 'bufferBeforeMin', 0, 240),
    bufferAfterMin: whole(input.bufferAfterMin ?? 0, 'bufferAfterMin', 0, 240),
    price: priceOf(input.price),
    hidden: flag(input.hidden ?? false, 'hidden'),
  }
}

/** Checks a change: only the fields given, by the same rules as a new service. Throws `InvalidServiceError`. */
export function validateServiceChange(input: Record<string, unknown>): ServiceChange {
  const given = Object.keys(input).filter((k) => input[k] !== undefined)
  // The required fields get valid stand-ins, so only what was given can be refused; the stand-ins are dropped below.
  const checked: ServiceChange = validateService({ name: '-', durationMin: 5, ...Object.fromEntries(given.map((k) => [k, input[k]])) })
  if (input.archived !== undefined) checked.archived = flag(input.archived, 'archived')
  const change = Object.fromEntries(Object.entries(checked).filter(([k]) => given.includes(k)))
  if (!Object.keys(change).length) throw new InvalidServiceError('Give at least one field to change')
  return change
}

/** What a client may see of a service: no buffers, no staff flags. */
export type ClientService = Pick<Service, 'id' | 'name' | 'description' | 'category' | 'durationMin' | 'price'>

/** The only shape in which services leave toward clients (the booking page, CL-01): hidden and archived ones left out. */
export const clientServices = (services: Service[]): ClientService[] =>
  services
    .filter((s) => !s.hidden && !s.archivedAt)
    .map(({ id, name, description, category, durationMin, price }) => ({ id, name, description, category, durationMin, price }))
