import type { NewPayment, StoredPayment } from '../../../domain/payment.ts'

/**
 * Driven port: payments businesses made to the platform (SA-18). Returns them whole; the payment use cases authorize
 * first and mask what the caller may not see.
 */
export interface SubscriptionPayments {
  /** The latest payments of a tenant, voided ones included, newest first. */
  list(tenantId: string): Promise<StoredPayment[] | 'not_found'>
  record(tenantId: string, input: NewPayment): Promise<StoredPayment | 'not_found' | 'reference_taken'>
  /** Marks a payment recorded by mistake. The row is kept. */
  void(tenantId: string, paymentId: string, input: { actorId: string; reason: string }): Promise<StoredPayment | 'not_found' | 'already_voided'>
}
