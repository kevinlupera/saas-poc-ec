// Service prices on screen (NA-06), in the main unit of the business's currency: USD until NA-03 makes it a setting.
import type { ServiceView } from '@saas/shared'

const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' })

export function priceText(price: ServiceView['price']) {
  if (!price) return 'Sin precio'
  if (price.kind === 'free') return 'Gratis'
  const amount = money.format((price.amountCents ?? 0) / 100)
  return price.kind === 'from' ? `Desde ${amount}` : amount
}

/** "8", "8.5" or "8,50" in cents; NaN when it is not an amount the API can store. */
export function parseAmount(text: string) {
  const cents = /^\d+([.,]\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text.trim().replace(',', '.')) * 100) : Number.NaN
  return cents <= 2_147_483_647 ? cents : Number.NaN
}
