/**
 * Offers pure checks: coupon math and limits validation, Asia/Dhaka expiry and
 * countdown arithmetic, WhatsApp link/message construction, incomplete-capture
 * validation and checkout error copy.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  checkoutErrorMessage,
  checkoutRequestSchema,
} from "../../lib/commerce/checkout.ts"
import {
  computeCouponDiscount,
  isCouponExpired,
  normalizeCouponCode,
} from "../../lib/offers/coupons.ts"
import {
  incompleteOrderCaptureSchema,
  recoveryCallHref,
  recoveryWhatsAppHref,
} from "../../lib/offers/incomplete.ts"
import { couponFormSchema } from "../../lib/offers/schema.ts"
import {
  countdownRemaining,
  dhakaLocalToIso,
  formatCountdownParts,
  isoToDhakaLocal,
  parseDhakaLocal,
} from "../../lib/offers/time.ts"
import {
  buildWhatsAppUrl,
  productEnquiryMessage,
  recoveryMessage,
  storefrontAbsoluteUrl,
  whatsappDigits,
} from "../../lib/offers/whatsapp.ts"
import { storeSettingsSchema } from "../../lib/stores/schema.ts"

const { check, finish } = createChecker()

// ---------------------------------------------------------------------------
// Coupon discount math
// ---------------------------------------------------------------------------

check(
  "a percent coupon floors fractional minor units",
  computeCouponDiscount({
    discountType: "PERCENT",
    percentOff: 10,
    subtotalMinor: 999,
  }) === 99
)

check(
  "a percent coupon applies its cap",
  computeCouponDiscount({
    discountType: "PERCENT",
    percentOff: 50,
    maxDiscountMinor: 500,
    subtotalMinor: 10000,
  }) === 500
)

check(
  "a discount larger than the subtotal cannot make a negative total",
  computeCouponDiscount({
    discountType: "FIXED",
    amountOffMinor: 25000,
    subtotalMinor: 10000,
  }) === 10000
)

check(
  "a fixed coupon subtracts its amount",
  computeCouponDiscount({
    discountType: "FIXED",
    amountOffMinor: 2500,
    subtotalMinor: 10000,
  }) === 2500
)

check(
  "a zero subtotal yields no discount",
  computeCouponDiscount({
    discountType: "PERCENT",
    percentOff: 100,
    subtotalMinor: 0,
  }) === 0
)

check("coupon codes normalise to uppercase", normalizeCouponCode(" eid10 ") === "EID10")

check(
  "expiry is compared at the boundary",
  isCouponExpired("2026-12-24T18:00:00.000Z", Date.parse("2026-12-24T18:00:00.000Z")) &&
    !isCouponExpired("2026-12-24T18:00:00.001Z", Date.parse("2026-12-24T18:00:00.000Z")) &&
    !isCouponExpired(null)
)

// ---------------------------------------------------------------------------
// Coupon form validation
// ---------------------------------------------------------------------------

const baseCoupon = {
  code: "EID10",
  discountType: "PERCENT" as const,
  percentOff: 10,
  amountOff: null,
  minOrder: null,
  maxDiscount: null,
  maxRedemptions: 100,
  perPhoneLimit: 1,
  expiresAt: "2026-12-31T23:59",
  isActive: true,
}

check(
  "a valid percent coupon is accepted",
  couponFormSchema.safeParse(baseCoupon).success
)

check(
  "a percent coupon without a percent is refused",
  !couponFormSchema.safeParse({ ...baseCoupon, percentOff: null }).success
)

check(
  "a fixed coupon without an amount is refused",
  !couponFormSchema.safeParse({
    ...baseCoupon,
    discountType: "FIXED",
    percentOff: null,
    amountOff: null,
  }).success
)

check(
  "a fixed coupon with an amount is accepted",
  couponFormSchema.safeParse({
    ...baseCoupon,
    discountType: "FIXED",
    percentOff: null,
    amountOff: 250,
  }).success
)

check(
  "a percent above 100 is refused",
  !couponFormSchema.safeParse({ ...baseCoupon, percentOff: 101 }).success
)

check(
  "a per-phone limit below one is refused",
  !couponFormSchema.safeParse({ ...baseCoupon, perPhoneLimit: 0 }).success
)

// ---------------------------------------------------------------------------
// Checkout request and error copy
// ---------------------------------------------------------------------------

const checkoutWithCoupon = checkoutRequestSchema.safeParse({
  quantity: 1,
  customer: { name: "Rahim", email: "rahim@example.com" },
  couponCode: " eid10 ",
  idempotencyKey: "idem-coupon-1",
})

check(
  "checkout accepts and trims a coupon code",
  checkoutWithCoupon.success && checkoutWithCoupon.data.couponCode === "eid10",
  checkoutWithCoupon.success ? checkoutWithCoupon.data.couponCode : checkoutWithCoupon.error.issues
)

const couponErrors: [string, string][] = [
  ["P0030", "not valid"],
  ["P0031", "no longer active"],
  ["P0032", "expired"],
  ["P0033", "minimum"],
  ["P0034", "usage limit"],
  ["P0035", "phone number"],
  ["P0036", "mobile number"],
]

for (const [code, needle] of couponErrors) {
  const text = checkoutErrorMessage(code)
  check(
    `checkout error ${code} has a clear coupon message`,
    text.toLowerCase().includes(needle),
    text
  )
}

// ---------------------------------------------------------------------------
// Asia/Dhaka time and countdown
// ---------------------------------------------------------------------------

check(
  "Dhaka midnight converts to the previous UTC evening",
  dhakaLocalToIso("2026-12-25T00:00") === "2026-12-24T18:00:00.000Z",
  dhakaLocalToIso("2026-12-25T00:00")
)

check(
  "a UTC instant renders back in Dhaka local time",
  isoToDhakaLocal("2026-12-24T18:00:00.000Z") === "2026-12-25T00:00",
  isoToDhakaLocal("2026-12-24T18:00:00.000Z")
)

check(
  "an impossible calendar date is refused",
  dhakaLocalToIso("2026-02-30T10:00") === null &&
    parseDhakaLocal("not-a-date") === null
)

const endsAt = parseDhakaLocal("2026-12-25T00:00")
check("a Dhaka local datetime parses to an instant", endsAt !== null)

const endsMs = endsAt?.getTime() ?? 0
const active = countdownRemaining(endsMs, endsMs - (1 * 86400 + 2 * 3600 + 3 * 60 + 4) * 1000)
check(
  "countdown splits days, hours, minutes and seconds",
  !active.expired &&
    active.days === 1 &&
    active.hours === 2 &&
    active.minutes === 3 &&
    active.seconds === 4 &&
    formatCountdownParts(active) === "1d 02h 03m 04s",
  active
)

const expired = countdownRemaining(endsMs, endsMs)
check(
  "countdown clamps to expired at the deadline",
  expired.expired &&
    expired.days === 0 &&
    expired.hours === 0 &&
    formatCountdownParts(expired) === "Ended",
  expired
)

// ---------------------------------------------------------------------------
// WhatsApp links and prepared messages
// ---------------------------------------------------------------------------

check(
  "a BD phone becomes wa.me digits",
  whatsappDigits("01712345678") === "8801712345678" &&
    whatsappDigits("+880 1712-345678") === "8801712345678" &&
    whatsappDigits("123") === null
)

const waUrl = buildWhatsAppUrl(
  "01712345678",
  productEnquiryMessage({
    storeName: "Dhaka Threads",
    productTitle: "Panjabi",
    priceLabel: "৳1,250.00",
    url: "https://dhaka-threads.bikry.store/",
  })
)

check(
  "the wa.me link carries the encoded product, price and URL",
  waUrl !== null &&
    waUrl.startsWith("https://wa.me/8801712345678?text=") &&
    decodeURIComponent(waUrl).includes("Panjabi") &&
    decodeURIComponent(waUrl).includes("৳1,250.00") &&
    decodeURIComponent(waUrl).includes("https://dhaka-threads.bikry.store/"),
  waUrl
)

check(
  "a bare storefront hostname becomes an absolute URL",
  storefrontAbsoluteUrl("shop.bikry.store") === "https://shop.bikry.store" &&
    storefrontAbsoluteUrl("http://shop.localhost:3000") === "http://shop.localhost:3000"
)

check(
  "the recovery message names the shopper and store",
  recoveryMessage({
    storeName: "Dhaka Threads",
    name: "Rahim",
    productTitle: "Panjabi",
  }).includes("Rahim") &&
    recoveryMessage({ storeName: "Dhaka Threads", name: "Rahim" }).includes("Dhaka Threads")
)

check(
  "recovery links use tel: and wa.me",
  recoveryCallHref("+8801712345678") === "tel:+8801712345678" &&
    (recoveryWhatsAppHref({
      phone: "+8801712345678",
      name: "Rahim",
      storeName: "Dhaka Threads",
    }) ?? "").startsWith("https://wa.me/8801712345678?text=")
)

// ---------------------------------------------------------------------------
// Incomplete capture validation and store WhatsApp setting
// ---------------------------------------------------------------------------

const captured = incompleteOrderCaptureSchema.safeParse({
  name: " Rahim ",
  phone: "01712345678",
  quantity: 2,
})

check(
  "incomplete capture normalises the phone and trims the name",
  captured.success &&
    captured.data.name === "Rahim" &&
    captured.data.phone === "+8801712345678",
  captured.success ? captured.data : captured.error.issues
)

check(
  "incomplete capture rejects a missing name or invalid phone",
  !incompleteOrderCaptureSchema.safeParse({ name: " ", phone: "01712345678" }).success &&
    !incompleteOrderCaptureSchema.safeParse({ name: "Rahim", phone: "+15550000000" }).success
)

const baseSettings = {
  tagline: "",
  description: "",
  contactEmail: "",
  supportUrl: "",
  seoTitle: "",
  seoDescription: "",
  analyticsConsentMode: "OPTIONAL" as const,
}

check(
  "store WhatsApp setting accepts a BD mobile number",
  storeSettingsSchema.safeParse({ ...baseSettings, whatsappNumber: "01712345678" }).success &&
    storeSettingsSchema.safeParse({ ...baseSettings, whatsappNumber: "+8801712345678" }).success
)

check(
  "store WhatsApp setting rejects a non-BD number",
  !storeSettingsSchema.safeParse({ ...baseSettings, whatsappNumber: "+15550000000" }).success
)

finish("offers")
