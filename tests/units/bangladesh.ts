/**
 * Bangladesh launch rules.
 *
 * Pure — no database, no network. Covers the BDT-only currency defaults and
 * formatting, the non-BDT payment guards, BD phone normalisation at checkout,
 * Asia/Dhaka date formatting and the address vocabulary reserved for Phase C.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { formatDate, formatDateTime, formatNumber } from "../../lib/format.ts"
import {
  BD_CURRENCY,
  BD_DIVISIONS,
  BD_LOCALE,
  BD_PHONE_ERROR,
  BD_TIME_ZONE,
  isBdtCurrency,
  isBdPostalCode,
  isValidBdPhone,
  normalizeBdPhone,
} from "../../lib/locale/bd.ts"
import { paymentCurrencyError } from "../../lib/payments/currency.ts"
import { sslcommerz } from "../../lib/payments/sslcommerz.ts"
import { checkoutRequestSchema } from "../../lib/commerce/checkout.ts"
import {
  createStoreSchema,
  formatPrice,
  SUPPORTED_CURRENCIES,
} from "../../lib/stores/schema.ts"
import type { PaymentIntent } from "../../lib/payments/types.ts"

const { check, finish } = createChecker()

async function rejects(
  run: () => Promise<unknown>
): Promise<{ threw: boolean; message: string }> {
  try {
    await run()
    return { threw: false, message: "" }
  } catch (error) {
    return {
      threw: true,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

// ---------------------------------------------------------------------------
// Currency defaults
// ---------------------------------------------------------------------------

check(
  "BDT is the only launch currency",
  SUPPORTED_CURRENCIES.length === 1 &&
    SUPPORTED_CURRENCIES[0]?.code === "BDT" &&
    BD_CURRENCY === "BDT",
  SUPPORTED_CURRENCIES
)

check(
  "the locale module uses en-BD and Asia/Dhaka",
  BD_LOCALE === "en-BD" && BD_TIME_ZONE === "Asia/Dhaka"
)

check(
  "a BDT store is accepted",
  createStoreSchema.safeParse({
    name: "Dhaka Threads",
    subdomain: "dhaka-threads",
    currency: "BDT",
  }).success
)

check(
  "a USD store is refused",
  createStoreSchema.safeParse({
    name: "Old Store",
    subdomain: "old-store",
    currency: "USD",
  }).success === false
)

check(
  "currency comparison is case-insensitive",
  isBdtCurrency("bdt") && isBdtCurrency("BDT") && !isBdtCurrency("USD")
)

// ---------------------------------------------------------------------------
// BDT formatting (exact output)
// ---------------------------------------------------------------------------

check(
  "290000 minor units renders as ৳2,900.00",
  formatPrice(290000, "BDT") === "৳2,900.00",
  formatPrice(290000, "BDT")
)

check(
  "2900 minor units renders as ৳29.00",
  formatPrice(2900, "BDT") === "৳29.00",
  formatPrice(2900, "BDT")
)

check(
  "zero renders as ৳0.00",
  formatPrice(0, "BDT") === "৳0.00",
  formatPrice(0, "BDT")
)

check(
  "7590000 minor units renders as ৳75,900.00",
  formatPrice(7590000, "BDT") === "৳75,900.00",
  formatPrice(7590000, "BDT")
)

check(
  "larger figures keep locale grouping",
  formatPrice(29000000, "BDT") === "৳290,000.00",
  formatPrice(29000000, "BDT")
)

check(
  "lowercase currency codes are accepted",
  formatPrice(290000, "bdt") === "৳2,900.00",
  formatPrice(290000, "bdt")
)

check(
  "a non-launch currency falls back to its code, grouped",
  formatPrice(2900, "USD") === "29.00 USD" &&
    formatPrice(123450, "XYZ") === "1,234.50 XYZ",
  { usd: formatPrice(2900, "USD"), xyz: formatPrice(123450, "XYZ") }
)

check("numbers use the BD locale", formatNumber(290000) === "290,000", formatNumber(290000))

// ---------------------------------------------------------------------------
// Non-BDT payment guards (billing + checkout)
// ---------------------------------------------------------------------------

check(
  "BDT billing and checkout are accepted",
  paymentCurrencyError("BDT", "billing") === null &&
    paymentCurrencyError("BDT", "checkout") === null
)

const billingError = paymentCurrencyError("USD", "billing")
check(
  "billing rejects a non-BDT invoice with a clear error",
  billingError !== null &&
    billingError.includes("invoice") &&
    billingError.includes("Only BDT"),
  billingError
)

const checkoutError = paymentCurrencyError("USD", "checkout")
check(
  "checkout rejects a non-BDT store with a clear error",
  checkoutError !== null &&
    checkoutError.includes("store") &&
    checkoutError.includes("Only BDT"),
  checkoutError
)

const originalNodeEnv = process.env.NODE_ENV
setEnv("NODE_ENV", "development")

const sslcommerzUsd = await rejects(() =>
  sslcommerz.createSession({
    attemptId: "attempt-1",
    amountMinor: 2900,
    currency: "USD",
    description: "Test order",
    returnUrl: "https://shop.example.com/order/abc",
    idempotencyKey: "idem-1",
  } satisfies PaymentIntent)
)

setEnv("NODE_ENV", originalNodeEnv)

check(
  "SSLCommerz refuses a non-BDT session before calling the provider",
  sslcommerzUsd.threw && sslcommerzUsd.message.includes("BDT"),
  sslcommerzUsd
)

// ---------------------------------------------------------------------------
// BD phone validation and normalisation
// ---------------------------------------------------------------------------

const acceptedPhones: [string, string][] = [
  ["01712345678", "+8801712345678"],
  ["01312345678", "+8801312345678"],
  ["01912345678", "+8801912345678"],
  ["+8801712345678", "+8801712345678"],
  ["8801712345678", "+8801712345678"],
  ["01712-345678", "+8801712345678"],
  ["+880 1712 345678", "+8801712345678"],
]

for (const [input, expected] of acceptedPhones) {
  check(
    `phone ${JSON.stringify(input)} normalises to ${expected}`,
    normalizeBdPhone(input) === expected && isValidBdPhone(input),
    normalizeBdPhone(input)
  )
}

const rejectedPhones = [
  "",
  "01212345678",
  "01112345678",
  "0171234567",
  "017123456789",
  "+880171234567",
  "+15550000000",
  "0171234567a",
  "n/a",
]

for (const input of rejectedPhones) {
  check(
    `phone ${JSON.stringify(input)} is rejected`,
    normalizeBdPhone(input) === null && !isValidBdPhone(input),
    normalizeBdPhone(input)
  )
}

// ---------------------------------------------------------------------------
// Checkout phone field
// ---------------------------------------------------------------------------

const baseCheckout = {
  quantity: 1,
  customer: { name: "Rahim", email: "rahim@example.com" },
  idempotencyKey: "idem-12345",
}

const validPhoneCheckout = checkoutRequestSchema.safeParse({
  ...baseCheckout,
  customer: { ...baseCheckout.customer, phone: "01712345678" },
})

check(
  "checkout accepts and normalises a BD mobile number",
  validPhoneCheckout.success &&
    validPhoneCheckout.data.customer.phone === "+8801712345678",
  validPhoneCheckout.success ? validPhoneCheckout.data.customer.phone : validPhoneCheckout.error.issues
)

const invalidPhoneCheckout = checkoutRequestSchema.safeParse({
  ...baseCheckout,
  customer: { ...baseCheckout.customer, phone: "+15550000000" },
})

check(
  "checkout rejects a non-BD phone with the clear message",
  !invalidPhoneCheckout.success &&
    invalidPhoneCheckout.error.issues.some((issue) => issue.message === BD_PHONE_ERROR),
  invalidPhoneCheckout.success ? undefined : invalidPhoneCheckout.error.issues
)

const emptyPhoneCheckout = checkoutRequestSchema.safeParse({
  ...baseCheckout,
  customer: { ...baseCheckout.customer, phone: "" },
})

check(
  "an empty optional phone is still accepted",
  emptyPhoneCheckout.success && emptyPhoneCheckout.data.customer.phone === ""
)

// ---------------------------------------------------------------------------
// Asia/Dhaka time zone formatting
// ---------------------------------------------------------------------------

check(
  "a UTC evening instant renders as the next day in Dhaka",
  formatDate("2026-12-24T18:30:00.000Z") === "Dec 25, 2026",
  formatDate("2026-12-24T18:30:00.000Z")
)

check(
  "date-time renders the Dhaka clock time",
  formatDateTime("2026-12-24T18:30:00.000Z") === "Dec 25, 2026, 12:30 AM",
  formatDateTime("2026-12-24T18:30:00.000Z")
)

check(
  "a UTC morning instant renders Dhaka afternoon",
  formatDateTime("2026-12-24T10:05:00.000Z") === "Dec 24, 2026, 4:05 PM",
  formatDateTime("2026-12-24T10:05:00.000Z")
)

check("a missing date renders as a dash", formatDate(null) === "—")

// ---------------------------------------------------------------------------
// BD address vocabulary (Phase C validation layer)
// ---------------------------------------------------------------------------

check(
  "the eight divisions include Dhaka and Chattogram",
  BD_DIVISIONS.length === 8 &&
    BD_DIVISIONS.includes("Dhaka") &&
    BD_DIVISIONS.includes("Chattogram"),
  BD_DIVISIONS
)

check(
  "a four-digit postal code is accepted and others are rejected",
  isBdPostalCode("1207") &&
    !isBdPostalCode("120") &&
    !isBdPostalCode("12070") &&
    !isBdPostalCode("12a7")
)

finish("bangladesh")
