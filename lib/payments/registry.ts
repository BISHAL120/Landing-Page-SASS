import { sslcommerz, sslcommerzConfigured, SSLCOMMERZ_KEY } from "./sslcommerz"
import { testGateway, TEST_GATEWAY_KEY } from "./test-gateway"
import {
  uddoktapay,
  uddoktapayConfigured,
  UDDOKTAPAY_KEY,
} from "./uddoktapay"
import type { PaymentProvider } from "./types"

/**
 * Which providers this deployment can take money through.
 *
 * Order is preference: the first is what a checkout uses when the shopper does
 * not choose, and what a store with a single option gets. UddoktaPay comes
 * first because it is the provider chosen for now; SSLCommerz follows, and the
 * test gateway is a stand-in that never appears in production.
 *
 * Resolved once at module load. Environment variables do not change while a
 * deployment is running, and re-reading them per request would make the list of
 * available providers - something the storefront renders - depend on when it was
 * asked.
 */
const PROVIDERS: PaymentProvider[] = [
  ...(uddoktapayConfigured() ? [uddoktapay] : []),
  ...(sslcommerzConfigured() ? [sslcommerz] : []),
  ...(process.env.NODE_ENV === "production" ? [] : [testGateway]),
]

export function getPaymentProvider(key: string): PaymentProvider | null {
  return PROVIDERS.find((provider) => provider.key === key) ?? null
}

/**
 * Whether a provider may be used to take money in this environment.
 *
 * Checked before a payment is opened as well as before a result is applied: a
 * key that is not in the list cannot have been chosen legitimately, and a
 * notification arriving for it is a configuration error rather than a payment.
 */
export function isProviderEnabled(key: string): boolean {
  return PROVIDERS.some((provider) => provider.key === key)
}

/** The provider a checkout uses when the shopper does not choose one. */
export function defaultPaymentProvider(): PaymentProvider | null {
  return PROVIDERS[0] ?? null
}

export type PublicProvider = {
  key: string
  label: string
  /** True for a stand-in that cannot take real money. */
  isTest: boolean
}

/**
 * What the checkout is allowed to offer.
 *
 * Deliberately not the provider objects: those carry the credentials and the
 * methods, and this list is handed to a browser. Keys and labels only.
 */
export function publicProviders(): PublicProvider[] {
  return PROVIDERS.map((provider) => ({
    key: provider.key,
    label: provider.label,
    isTest: provider.isTest,
  }))
}

export { UDDOKTAPAY_KEY, SSLCOMMERZ_KEY, TEST_GATEWAY_KEY }
