// Free plan and trial (SA-08). A business on trial uses a plan until a set day; then, as the policy says, it moves
// to the free plan or becomes read-only (suspended, as SA-03) until staff decide. Notices go out 7, 3 and 1 days before.

export const TRIAL_EXPIRY_ACTIONS = ['free', 'block'] as const
export type TrialExpiryAction = (typeof TRIAL_EXPIRY_ACTIONS)[number]

export interface TrialPolicy {
  /** Length of a new trial, in days. */
  days: number
  /** What happens when a trial ends without a paid plan. */
  onExpiry: TrialExpiryAction
  /** The free plan (price 0) a business moves to when `onExpiry` is `free`. */
  freePlanId: string | null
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
/** The tenant already has a trial, or had one: one trial per business. */
export class TrialNotAllowedError extends Error {
  override readonly name = 'TrialNotAllowedError'
  readonly code: 'trial_already_used'
  constructor() {
    super('This business already had a trial')
    this.code = 'trial_already_used'
  }
}

/** Checks a trial policy. Throws `InvalidTrialPolicyError`. */
export function validateTrialPolicy(input: { days: unknown; onExpiry: unknown; freePlanId?: unknown }): TrialPolicy {
  if (typeof input.days !== 'number' || !Number.isInteger(input.days) || input.days < 1 || input.days > 90) throw new InvalidTrialPolicyError('days must be a whole number from 1 to 90')
  if (!TRIAL_EXPIRY_ACTIONS.includes(input.onExpiry as TrialExpiryAction)) throw new InvalidTrialPolicyError(`onExpiry must be one of ${TRIAL_EXPIRY_ACTIONS.join(', ')}`)
  const freePlanId = typeof input.freePlanId === 'string' && input.freePlanId ? input.freePlanId : null
  if (input.onExpiry === 'free' && !freePlanId) throw new InvalidTrialPolicyError('freePlanId is required when onExpiry is free')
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

/** The notice to the owner (Spanish, the platform's default language). */
export function trialNoticeMessage(input: { businessName: string; endsAt: Date; daysLeft: number; onExpiry: TrialExpiryAction; freePlanName?: string; timeZone?: string }) {
  const date = new Intl.DateTimeFormat('es-EC', { dateStyle: 'long', timeZone: input.timeZone ?? 'America/Guayaquil' }).format(input.endsAt)
  const when = input.daysLeft === 1 ? 'mañana' : `en ${input.daysLeft} días`
  const after =
    input.onExpiry === 'free'
      ? `Después pasará al plan ${input.freePlanName ?? 'gratis'}, con sus límites.`
      : 'Después quedará en solo lectura: tus datos se conservan, pero no podrás recibir reservas nuevas hasta elegir un plan.'
  const text = `Hola. La prueba gratis de ${input.businessName} termina el ${date}. ${after} Para seguir sin cambios, contáctanos y elige un plan.`
  return { subject: `Tu prueba de ${input.businessName} termina ${when}`, text, html: `<p>${escapeHtml(text)}</p>` }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
