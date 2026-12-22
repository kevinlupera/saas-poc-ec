// Platform admin (/admin) helpers. The API owns every rule; these only shape text for staff.

type ApiFailure = { status?: number; statusCode?: number; data?: { data?: { code?: string } } }

/** Spanish message for a failed platform API call (ofetch FetchError). */
export function platformErrorMessage(cause: unknown, conflict = 'Ya existe un registro con esos datos.') {
  const failure = cause && typeof cause === 'object' ? (cause as ApiFailure) : undefined
  const status = failure?.status ?? failure?.statusCode
  if (status === 400) return 'Revisa los datos: hay un campo vacío o fuera de rango.'
  if (status === 401) return 'Tu sesión terminó. Inicia sesión de nuevo.'
  if (status === 403) return 'Tu rol no permite esta acción.'
  if (status === 404) return 'No lo encontramos. Puede que otra persona lo haya cambiado; recarga la página.'
  if (status === 409) return conflict
  return 'No pudimos completar la solicitud. Comprueba tu conexión e inténtalo de nuevo.'
}

/** Request lifecycle for platform screens: one action at a time, a Spanish error. */
export function usePlatformAction(conflict?: string) {
  const pending = ref(false)
  const error = ref('')
  async function run(action: () => Promise<void>) {
    if (pending.value) return
    pending.value = true
    error.value = ''
    try {
      await action()
    } catch (cause) {
      error.value = platformErrorMessage(cause, conflict)
    } finally {
      pending.value = false
    }
  }
  return { pending, error, run }
}

/** 1900, 'USD' -> 'US$19.00' (es-EC). */
export function formatMoney(cents: number, currency: string) {
  return new Intl.NumberFormat('es-EC', { style: 'currency', currency }).format(cents / 100)
}

/** null -> 'Ilimitado'. */
export const limitText = (value: number | null) => (value === null ? 'Ilimitado' : String(value))
