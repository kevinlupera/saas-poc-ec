import { PLAN_MAX_INT } from './plan.ts'
import type { PaymentVisibility } from './platform.ts'

// Subscription payments (SA-18): what a business paid the platform, recorded by hand by staff until recurring
// billing exists (SA-09). Not the payments a business takes from its own clients (NA-40): those are its data.

export const PAYMENT_METHODS = ['transfer', 'cash', 'card'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export interface PaymentInput {
  /** In the smallest unit of `currency` (cents for USD). */
  amountCents: number
  /** ISO 4217 code, upper case. */
  currency: string
  method: PaymentMethod
  /** The calendar date it was paid, `YYYY-MM-DD`. */
  paidOn: string
  /** Bank or terminal reference, normalized (`normalizeReference`); optional only for cash. Never a card number. */
  reference: string | null
  payerName: string | null
  note: string | null
}

export interface NewPayment extends PaymentInput {
  actorId: string
}

/** A payment as stored, with everything. Leaves the core only through `presentPayment`. */
export interface StoredPayment extends PaymentInput {
  id: string
  recordedAt: Date
  /** The staff member's email, or the stored actor id. */
  recordedBy: string
  /** Set when staff recorded it by mistake: the row stays, but it does not count. */
  voided: { at: Date; by: string; reason: string } | null
}

/** A payment as one principal may see it. Masked: no reference, payer, note or void reason (free text can repeat them). */
export interface PresentedPayment extends Omit<StoredPayment, 'voided'> {
  referenceLast4: string | null
  voided: { at: Date; by: string; reason: string | null } | null
}

export interface PaymentList {
  visibility: Exclude<PaymentVisibility, 'none'>
  items: PresentedPayment[]
}

export class InvalidPaymentError extends Error {
  override readonly name = 'InvalidPaymentError'
}
export class PaymentNotFoundError extends Error {
  override readonly name = 'PaymentNotFoundError'
}
/** The business already has a payment with that method and reference that is not voided: most likely the same one. */
export class PaymentReferenceTakenError extends Error {
  override readonly name = 'PaymentReferenceTakenError'
  readonly code = 'payment_reference_taken'
}
export class PaymentAlreadyVoidedError extends Error {
  override readonly name = 'PaymentAlreadyVoidedError'
  readonly code = 'payment_already_voided'
}

/** Shorter references give no hint: 4 characters would be most of them. */
const MIN_REFERENCE_FOR_HINT = 8

/** The only way a stored payment leaves the core: anything but `full` is masked. */
export function presentPayment(payment: StoredPayment, visibility: PaymentVisibility): PresentedPayment {
  const { reference } = payment
  const referenceLast4 = reference && reference.length >= MIN_REFERENCE_FOR_HINT ? reference.slice(-4) : null
  if (visibility === 'full') return { ...payment, referenceLast4 }
  // Named one by one: a field added to StoredPayment is a type error here until someone decides who sees it.
  return {
    id: payment.id,
    amountCents: payment.amountCents,
    currency: payment.currency,
    method: payment.method,
    paidOn: payment.paidOn,
    referenceLast4,
    reference: null,
    payerName: null,
    note: null,
    recordedAt: payment.recordedAt,
    recordedBy: payment.recordedBy,
    voided: payment.voided && { at: payment.voided.at, by: payment.voided.by, reason: null },
  }
}

const optionalText = (value: unknown, field: string, max: number): string | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new InvalidPaymentError(`${field} must be text`)
  const v = value.trim()
  if (v.length > max) throw new InvalidPaymentError(`${field} must have at most ${max} characters`)
  if (containsCardNumber(v)) throw new InvalidPaymentError(`${field} looks like a card number: never record one (at most its last 4 digits or the authorization code)`)
  return v || null
}

/** Upper case, without spaces or dashes: `trx 0098-7654` and `TRX-00987654` are one transfer to the duplicate check. */
export const normalizeReference = (reference: string) => reference.replace(/[\s-]/g, '').toUpperCase()

const luhn = (digits: string) => {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2
    sum += d
  }
  return sum % 10 === 0
}

/** Numbers in a row with only spaces, dashes, dots, slashes or underscores between them. */
const NUMBER_RUN = /\d+(?:[\s\p{Pd}./_]+\d+)*/gu

/**
 * 13 to 19 digits that pass Luhn: a card number we must never store. Every stretch of whole numbers in a run is
 * tried, so neither the separators nor a date or an installment next to the card hides it.
 */
export const containsCardNumber = (text: string) =>
  (text.match(NUMBER_RUN) ?? []).some((run) => {
    const numbers = run.split(/\D+/)
    return numbers.some((_, start) => {
      let digits = ''
      for (let i = start; i < numbers.length && digits.length < 19; i++) {
        digits += numbers[i]
        if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true
      }
      return false
    })
  })

/** Recorded payments start here: an earlier date is a typo in the year. */
export const EARLIEST_PAID_ON = '2020-01-01'

const isCalendarDate = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v)
}

/**
 * Checks and normalizes a payment. Throws `InvalidPaymentError`.
 * "Today" is the UTC date, never behind the date in the Americas; staff ahead of UTC cannot use their own date for part of the day.
 */
export function parsePayment(input: Record<string, unknown>, now: Date): PaymentInput {
  const { amountCents, paidOn } = input
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents < 1 || amountCents > PLAN_MAX_INT) {
    throw new InvalidPaymentError(`amountCents must be a whole number from 1 to ${PLAN_MAX_INT}`)
  }
  const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : ''
  if (!/^[A-Z]{3}$/.test(currency)) throw new InvalidPaymentError('currency must be an ISO 4217 code such as USD')
  const method = PAYMENT_METHODS.find((m) => m === input.method)
  if (!method) throw new InvalidPaymentError(`method must be one of ${PAYMENT_METHODS.join(', ')}`)
  if (typeof paidOn !== 'string' || !isCalendarDate(paidOn)) throw new InvalidPaymentError('paidOn must be a date such as 2026-12-31')
  if (paidOn > now.toISOString().slice(0, 10)) throw new InvalidPaymentError('paidOn cannot be in the future')
  if (paidOn < EARLIEST_PAID_ON) throw new InvalidPaymentError(`paidOn cannot be before ${EARLIEST_PAID_ON}`)
  const text = optionalText(input.reference, 'reference', 100)
  const reference = text && (normalizeReference(text) || null)
  if (!reference && method !== 'cash') throw new InvalidPaymentError('reference is required unless the payment is in cash')
  return { amountCents, currency, method, paidOn, reference, payerName: optionalText(input.payerName, 'payerName', 200), note: optionalText(input.note, 'note', 500) }
}
