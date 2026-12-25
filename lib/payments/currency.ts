import { isBdtCurrency } from "@/lib/locale/bd"

/**
 * Launch currency guard for the two payment choke points.
 *
 * Bikry is BDT-only at launch. Invoices and store orders are priced in the
 * catalogue's or store's currency, and until Sir expands the currency list a
 * non-BDT row must be refused with a readable error rather than sent to a
 * provider that would convert it silently.
 */
export type PaymentCurrencyContext = "billing" | "checkout"

export const BILLING_CURRENCY_ERROR = (currency: string) =>
  `This invoice is in ${currency || "an unknown currency"}. Only BDT payments are supported right now.`

export const CHECKOUT_CURRENCY_ERROR = (currency: string) =>
  `This store is priced in ${currency || "an unknown currency"}. Only BDT payments are supported right now.`

export function paymentCurrencyError(
  currency: string,
  context: PaymentCurrencyContext
): string | null {
  if (isBdtCurrency(currency)) {
    return null
  }

  return context === "billing"
    ? BILLING_CURRENCY_ERROR(currency)
    : CHECKOUT_CURRENCY_ERROR(currency)
}
