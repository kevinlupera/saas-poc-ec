import {
  InvalidPaymentError,
  parsePayment,
  PaymentAlreadyVoidedError,
  PaymentNotFoundError,
  PaymentReferenceTakenError,
  presentPayment,
  type PaymentList,
  type PresentedPayment,
} from '../../domain/payment.ts'
import { TenantNotFoundError } from '../../domain/plan.ts'
import { paymentVisibility } from '../../domain/platform.ts'
import type { Principal } from '../../domain/principal.ts'
import { parseReason } from '../../domain/tenant.ts'
import type { SubscriptionPayments } from '../ports/out/subscription-payments.ts'
import { authorizePlatformAction } from './authorize-platform-action.ts'

/** SA-18: payments businesses made to the platform. Every staff role reads them, soporte masked; finanzas and superadmin write. */
export function makePaymentUseCases(payments: SubscriptionPayments, now: () => Date = () => new Date()) {
  return {
    async list(principal: Principal, tenantId: string): Promise<PaymentList> {
      authorizePlatformAction(principal, 'platform:payments:read')
      const visibility = paymentVisibility(principal) === 'full' ? 'full' : 'masked'
      const rows = await payments.list(tenantId)
      if (rows === 'not_found') throw new TenantNotFoundError('Unknown tenant')
      return { visibility, items: rows.map((p) => presentPayment(p, visibility)) }
    },

    async record(principal: Principal, tenantId: string, input: Record<string, unknown>): Promise<PresentedPayment> {
      authorizePlatformAction(principal, 'platform:payments:manage')
      const result = await payments.record(tenantId, { ...parsePayment(input, now()), actorId: principal.id })
      if (result === 'not_found') throw new TenantNotFoundError('Unknown tenant')
      if (result === 'reference_taken') throw new PaymentReferenceTakenError('This payment is already recorded')
      return presentPayment(result, paymentVisibility(principal))
    },

    async void(principal: Principal, tenantId: string, paymentId: string, input: { reason: unknown }): Promise<PresentedPayment> {
      authorizePlatformAction(principal, 'platform:payments:manage')
      const result = await payments.void(tenantId, paymentId, { actorId: principal.id, reason: parseReason(input.reason, InvalidPaymentError) })
      if (result === 'not_found') throw new PaymentNotFoundError('Unknown payment')
      if (result === 'already_voided') throw new PaymentAlreadyVoidedError('The payment is already voided')
      return presentPayment(result, paymentVisibility(principal))
    },
  }
}

export type PaymentUseCases = ReturnType<typeof makePaymentUseCases>
