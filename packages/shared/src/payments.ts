import { z } from 'zod'

// Payments businesses made to the platform (SA-18). Soporte gets them masked by the API: `reference`, `payerName`,
// `note` and the void reason are null, and `referenceLast4` is the only hint.

export const PaymentMethodSchema = z.enum(['transfer', 'cash', 'card'])

export const PaymentSchema = z.object({
  id: z.string(),
  amountCents: z.number(),
  currency: z.string(),
  method: PaymentMethodSchema,
  paidOn: z.string(),
  referenceLast4: z.string().nullable(),
  reference: z.string().nullable(),
  payerName: z.string().nullable(),
  note: z.string().nullable(),
  recordedAt: z.string(),
  recordedBy: z.string(),
  voided: z.object({ at: z.string(), by: z.string(), reason: z.string().nullable() }).nullable(),
})
export type PaymentView = z.infer<typeof PaymentSchema>

/** GET /api/platform/tenants/{tenantId}/payments response. */
export const PaymentListSchema = z.object({ visibility: z.enum(['masked', 'full']), items: z.array(PaymentSchema) })
export type PaymentListView = z.infer<typeof PaymentListSchema>

/** POST /api/platform/tenants/{tenantId}/payments body. The core checks ranges, the date and the reference. */
export const RecordPaymentRequestSchema = z.object({
  amountCents: z.number(),
  currency: z.string(),
  method: PaymentMethodSchema,
  paidOn: z.string(),
  reference: z.string().nullish(),
  payerName: z.string().nullish(),
  note: z.string().nullish(),
})
export type RecordPaymentRequest = z.infer<typeof RecordPaymentRequestSchema>

/** POST /api/platform/tenants/{tenantId}/payments/{paymentId}/void body. */
export const VoidPaymentRequestSchema = z.object({ reason: z.string() })
