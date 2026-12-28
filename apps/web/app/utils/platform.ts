// Platform admin (/admin) helpers. The API owns every rule; these only shape text for staff.

type ApiFailure = { status?: number; statusCode?: number; data?: { message?: unknown; data?: { code?: string } } }

/**
 * Spanish message for a failed platform API call (ofetch FetchError). With `showRefusal`, a 400 also quotes the API's
 * own message, which names the field: for forms with many fields (templates), where the generic text gives no hint.
 */
export function platformErrorMessage(cause: unknown, conflict = 'Ya existe un registro con esos datos.', showRefusal = false) {
  const failure = cause && typeof cause === 'object' ? (cause as ApiFailure) : undefined
  const status = failure?.status ?? failure?.statusCode
  const refusal = typeof failure?.data?.message === 'string' ? failure.data.message : ''
  if (status === 400 && showRefusal && refusal) return `Revisa los datos. La plataforma lo rechazó con este detalle: ${refusal}`
  if (status === 400) return 'Revisa los datos: hay un campo vacío o fuera de rango.'
  if (status === 401) return 'Tu sesión terminó. Inicia sesión de nuevo.'
  if (status === 403) return 'Tu rol no permite esta acción.'
  if (status === 404) return 'No lo encontramos. Puede que otra persona lo haya cambiado; recarga la página.'
  if (status === 409) return conflict
  return 'No pudimos completar la solicitud. Comprueba tu conexión e inténtalo de nuevo.'
}

/** Request lifecycle for platform screens: one action at a time, a Spanish error. */
export function usePlatformAction(conflict?: string, options: { showRefusal?: boolean } = {}) {
  const pending = ref(false)
  const error = ref('')
  async function run(action: () => Promise<void>) {
    if (pending.value) return
    pending.value = true
    error.value = ''
    try {
      await action()
    } catch (cause) {
      error.value = platformErrorMessage(cause, conflict, options.showRefusal)
    } finally {
      pending.value = false
    }
  }
  return { pending, error, run }
}

/** Decimal places of a currency's minor unit (USD 2, JPY 0); 2 for a code Intl does not know. */
export function minorDigits(currency: string) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

/** Amount in the currency's smallest unit -> '19,00 US$' style text (es-EC). */
export function formatMoney(minor: number, currency: string) {
  try {
    return new Intl.NumberFormat('es-EC', { style: 'currency', currency }).format(minor / 10 ** minorDigits(currency))
  } catch {
    return `${minor} ${currency}`
  }
}

/** '19,50' or '19.50' -> the currency's smallest unit (1950 for USD); NaN when it is not an amount in that currency. */
export function parseMoney(text: string, currency: string) {
  const digits = minorDigits(currency)
  const amount = text.trim().replace(',', '.')
  const pattern = digits ? new RegExp(`^\\d+(\\.\\d{1,${digits}})?$`) : /^\d+$/
  return pattern.test(amount) ? Math.round(Number(amount) * 10 ** digits) : Number.NaN
}

/** How a subscription payment was made (SA-18), as staff call it. */
export const PAYMENT_METHOD_LABELS = { transfer: 'Transferencia', cash: 'Efectivo', card: 'Tarjeta' } as const

/** Tenant status (SA-01) as staff call it. */
export const TENANT_STATUS_LABELS = { trial: 'En prueba', active: 'Activo', past_due: 'Moroso', suspended: 'Suspendido' } as const

/** A tenant member's role (core ROLES) as staff call it; an unknown role shows as stored. */
const MEMBER_ROLE_LABELS: Record<string, string> = { owner: 'Dueño', admin: 'Administrador', recepcion: 'Recepción', profesional: 'Profesional' }
export const memberRoleLabel = (role: string) => MEMBER_ROLE_LABELS[role] ?? role

/** null -> 'Ilimitado'. */
export const limitText = (value: number | null) => (value === null ? 'Ilimitado' : String(value))

/** Module stages (SA-14), as staff read them. */
export const MODULE_STAGE_LABELS: Record<'general' | 'beta' | 'disabled', string> = {
  general: 'General (según el plan)',
  beta: 'Beta (solo negocios con acceso)',
  disabled: 'Desactivado para todos',
}

/** Why a module is on or off for one business (SA-14). */
export function moduleSourceLabel(m: { source: string; override: { enabled: boolean } | null }) {
  if (m.source === 'override') return m.override?.enabled ? 'Activado por el equipo para este negocio' : 'Desactivado por el equipo para este negocio'
  const labels: Record<string, string> = {
    plan: 'Incluido en su plan',
    no_plan: 'Sin plan asignado: tiene los módulos generales',
    not_in_plan: 'Su plan no lo incluye',
    beta: 'En beta: este negocio no tiene acceso',
    disabled: 'Desactivado para todos',
  }
  return labels[m.source] ?? m.source
}

/**
 * SA-05: what to do about an owner's email the mail service did not confirm. Sending again is harmless for an owner
 * with a password (a note to sign in); for one without, a new link voids the one that may still arrive.
 */
export const ownerEmailUncertainAdvice = (ownerHasPassword: boolean) =>
  ownerHasPassword
    ? 'Si no le llega, envíalo de nuevo: solo le indica cómo iniciar sesión.'
    : 'Pregúntale antes de enviarlo de nuevo, porque un email nuevo anula el enlace anterior.'
