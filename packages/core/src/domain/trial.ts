// Free plan and trial (SA-08). A business on trial uses a plan until a set day; then, as the policy says, it moves
// to the free plan or becomes read-only (suspended, as SA-03) until staff decide. Notices go out 7, 3 and 1 days before.

export const TRIAL_EXPIRY_ACTIONS = ['free', 'block'] as const
export type TrialExpiryAction = (typeof TRIAL_EXPIRY_ACTIONS)[number]

export interface TrialPolicy {
  /** Length of a new trial, in days. */
  days: number
  /** What happens when a trial ends without a paid plan. */
  onExpiry: TrialExpiryAction
  /**
   * The free plan (price 0): where a business without a plan of its own lands when its trial ends, active (`free`) or
   * suspended (`block`). Required in both, so a trial never ends with no plan (no plan means no limits).
   */
  freePlanId: string
}

/** Days before the end when the owner is told, largest first. */
export const TRIAL_NOTICE_DAYS = [7, 3, 1] as const

export class InvalidTrialPolicyError extends Error {
  override readonly name = 'InvalidTrialPolicyError'
}
/** The plan chosen as free costs money: a business would be charged without asking. */
export class PlanNotFreeError extends Error {
  override readonly name = 'PlanNotFreeError'
}
const TRIAL_REFUSALS = {
  trial_already_used: 'This business already had a trial',
  paid_plan: 'This business is on a paid plan: a trial would replace it',
  tenant_suspended: 'This business is suspended',
} as const
export type TrialRefusal = keyof typeof TRIAL_REFUSALS

/**
 * A trial cannot start: the business already had one (one per business), it is on a paid plan (the trial would
 * replace it, and the trial's end would not give it back), or it is suspended.
 */
export class TrialNotAllowedError extends Error {
  override readonly name = 'TrialNotAllowedError'
  readonly code: TrialRefusal
  constructor(code: TrialRefusal) {
    super(TRIAL_REFUSALS[code])
    this.code = code
  }
}

/** Checks a trial policy. Throws `InvalidTrialPolicyError`. */
export function validateTrialPolicy(input: { days: unknown; onExpiry: unknown; freePlanId?: unknown }): TrialPolicy {
  if (typeof input.days !== 'number' || !Number.isInteger(input.days) || input.days < 1 || input.days > 90) throw new InvalidTrialPolicyError('days must be a whole number from 1 to 90')
  if (!TRIAL_EXPIRY_ACTIONS.includes(input.onExpiry as TrialExpiryAction)) throw new InvalidTrialPolicyError(`onExpiry must be one of ${TRIAL_EXPIRY_ACTIONS.join(', ')}`)
  const freePlanId = typeof input.freePlanId === 'string' ? input.freePlanId.trim() : ''
  if (!freePlanId) throw new InvalidTrialPolicyError('freePlanId is required: the free plan is where a business with no plan of its own lands')
  return { days: input.days, onExpiry: input.onExpiry as TrialExpiryAction, freePlanId }
}

const DAY = 86_400_000

/**
 * Which notice is due now for a trial ending at `endsAt`: the smallest of 7, 3 and 1 days that the time left is
 * within, or null (more than 7 days left, or already ended). A run that misses a day sends only the closest notice.
 */
export function trialNoticeDue(endsAt: Date, now: Date): (typeof TRIAL_NOTICE_DAYS)[number] | null {
  const left = endsAt.getTime() - now.getTime()
  if (left <= 0) return null
  const due = TRIAL_NOTICE_DAYS.filter((d) => left <= d * DAY)
  return due.length ? due[due.length - 1]! : null
}

/** The end date as the business reads it: in its own time zone; the platform's when unknown or not valid. */
function endDate(endsAt: Date, timeZone: string | undefined) {
  try {
    return new Intl.DateTimeFormat('es-EC', { dateStyle: 'long', timeZone: timeZone ?? 'America/Guayaquil' }).format(endsAt)
  } catch {
    return new Intl.DateTimeFormat('es-EC', { dateStyle: 'long', timeZone: 'America/Guayaquil' }).format(endsAt)
  }
}

/**
 * The notice to the owner (Spanish, the platform's default language). It says the time actually left, not the
 * threshold that made it due: a notice sent late, or for a short trial, must not say more days than remain.
 */
export function trialNoticeMessage(input: {
  businessName: string
  endsAt: Date
  now: Date
  /** The plan the business will be on after the trial, or null when it turns read-only. */
  nextPlanName: string | null
  timeZone?: string
}) {
  const date = endDate(input.endsAt, input.timeZone)
  const left = input.endsAt.getTime() - input.now.getTime()
  // Whole days left, never more; a minute's slack so a notice sent just after the 2-day mark still says 2, not 1.
  const days = Math.floor((left + 60_000) / DAY)
  const when = left < DAY ? 'en menos de un día' : `en ${days} ${days === 1 ? 'día' : 'días'}`
  const after =
    input.nextPlanName !== null
      ? `Después pasará al plan ${input.nextPlanName}, con sus límites.`
      : 'Después quedará en solo lectura: tus datos se conservan, pero no podrás recibir reservas nuevas hasta elegir un plan.'
  const text = `Hola. La prueba gratis de ${input.businessName} termina el ${date}. ${after} Para seguir sin cambios, contáctanos y elige un plan.`
  return { subject: `Tu prueba de ${input.businessName} termina ${when}`, text, html: `<p>${escapeHtml(text)}</p>` }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
