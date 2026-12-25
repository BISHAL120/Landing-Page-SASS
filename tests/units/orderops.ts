/**
 * Order-ops pure checks: confirmation workflow transitions, duplicate-order
 * detection, phone history aggregation, own-store risk scoring, printable
 * invoice/label model, input schemas and checkout block copy.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { checkoutErrorMessage } from "../../lib/commerce/checkout.ts"
import {
  DEFAULT_DUPLICATE_WINDOW_MINUTES,
  findDuplicateMatches,
  isWithinDuplicateWindow,
  normalizeDuplicatePhone,
  toDuplicateFlag,
  type DuplicateCandidate,
} from "../../lib/orderops/duplicates.ts"
import {
  aggregatePhoneHistory,
  buildPhoneHistory,
  countsTowardTotalSpent,
  type PhoneHistoryOrder,
} from "../../lib/orderops/history.ts"
import {
  buildInvoiceDocumentModel,
  codDueMinor,
  extractBrandingColor,
  INVOICE_LABELS,
} from "../../lib/orderops/invoice.ts"
import {
  computeRiskAssessment,
  RISK_DISCLAIMER,
  RISK_SCOPE_LABEL,
} from "../../lib/orderops/risk.ts"
import {
  blockedPhoneInputSchema,
  bulkConfirmInputSchema,
  orderCallLogInputSchema,
  orderConfirmationInputSchema,
} from "../../lib/orderops/schema.ts"
import {
  isOrderConfirmationState,
  isValidConfirmationTransition,
  nextConfirmationStates,
} from "../../lib/orderops/workflow.ts"
import { storeSettingsSchema } from "../../lib/stores/schema.ts"

const { check, finish } = createChecker()

// ---------------------------------------------------------------------------
// Confirmation workflow
// ---------------------------------------------------------------------------

check(
  "pending-call can confirm, mark unreachable, or record customer cancellation",
  isValidConfirmationTransition("PENDING_CALL", "CONFIRMED") &&
    isValidConfirmationTransition("PENDING_CALL", "UNREACHABLE") &&
    isValidConfirmationTransition("PENDING_CALL", "CANCELLED_BY_CUSTOMER")
)

check(
  "unreachable can be retried back to pending-call or resolved",
  isValidConfirmationTransition("UNREACHABLE", "PENDING_CALL") &&
    isValidConfirmationTransition("UNREACHABLE", "CONFIRMED") &&
    isValidConfirmationTransition("UNREACHABLE", "CANCELLED_BY_CUSTOMER")
)

check(
  "confirmed can only move to cancelled-by-customer and cancelled is terminal",
  isValidConfirmationTransition("CONFIRMED", "CANCELLED_BY_CUSTOMER") &&
    !isValidConfirmationTransition("CONFIRMED", "UNREACHABLE") &&
    !isValidConfirmationTransition("CONFIRMED", "PENDING_CALL") &&
    nextConfirmationStates("CANCELLED_BY_CUSTOMER").length === 0
)

check(
  "same-state and unknown states are refused",
  !isValidConfirmationTransition("PENDING_CALL", "PENDING_CALL") &&
    !isValidConfirmationTransition("UNREACHABLE", "UNREACHABLE") &&
    isOrderConfirmationState("UNREACHABLE") &&
    !isOrderConfirmationState("PENDING")
)

// ---------------------------------------------------------------------------
// Duplicate-order detection
// ---------------------------------------------------------------------------

const phone = "01712345678"
const baseTime = "2026-12-24T10:00:00.000Z"

const target: DuplicateCandidate = {
  id: "o1",
  storeId: "s1",
  phone,
  totalMinor: 10000,
  productIds: ["p1"],
  createdAt: baseTime,
}

const sameAmount: DuplicateCandidate = {
  id: "o2",
  storeId: "s1",
  phone: "+8801712345678",
  totalMinor: 10000,
  productIds: ["p2"],
  createdAt: "2026-12-24T10:15:00.000Z",
}

const sameProduct: DuplicateCandidate = {
  id: "o3",
  storeId: "s1",
  phone,
  totalMinor: 20000,
  productIds: ["p1"],
  createdAt: "2026-12-24T10:30:00.000Z",
}

const differentStore = { ...sameAmount, id: "o4", storeId: "s2" }
const differentPhone = { ...sameAmount, id: "o5", phone: "01812345678" }
const outsideWindow = {
  ...sameAmount,
  id: "o6",
  createdAt: "2026-12-24T12:30:00.000Z",
}

check(
  "phone normalisation accepts stored BD formats and rejects junk",
  normalizeDuplicatePhone(phone) === "+8801712345678" &&
    normalizeDuplicatePhone("+880 1712-345678") === "+8801712345678" &&
    normalizeDuplicatePhone("123") === null &&
    normalizeDuplicatePhone(null) === null
)

check(
  "same amount within the window is a duplicate; same store and phone required",
  findDuplicateMatches(
    target,
    [sameAmount, differentStore, differentPhone],
    DEFAULT_DUPLICATE_WINDOW_MINUTES
  ).length === 1 &&
    findDuplicateMatches(target, [sameAmount], 60)[0]?.reasons.includes(
      "SAME_AMOUNT"
    )
)

check(
  "same product with a different amount is flagged with SAME_PRODUCT only",
  findDuplicateMatches(target, [sameProduct], 60)[0]?.reasons.join(",") ===
    "SAME_PRODUCT"
)

check(
  "outside the window and wrong store/phone are not duplicates",
  findDuplicateMatches(target, [outsideWindow], 60).length === 0 &&
    findDuplicateMatches(target, [differentStore, differentPhone], 60).length === 0 &&
    isWithinDuplicateWindow(baseTime, "2026-12-24T11:00:00.000Z", 60) &&
    !isWithinDuplicateWindow(baseTime, "2026-12-24T11:00:00.001Z", 60)
)

check(
  "missing phone never produces a duplicate match",
  findDuplicateMatches({ ...target, phone: null }, [sameAmount], 60).length === 0
)

const flag = toDuplicateFlag(
  target.id,
  findDuplicateMatches(target, [sameAmount, sameProduct], 60),
  60
)

check(
  "duplicate flag merges reasons and matching order ids",
  flag !== null &&
    flag.reasons.includes("SAME_AMOUNT") &&
    flag.reasons.includes("SAME_PRODUCT") &&
    flag.matchingOrderIds.length === 2 &&
    flag.windowMinutes === 60 &&
    toDuplicateFlag(target.id, [], 60) === null
)

// ---------------------------------------------------------------------------
// Phone history aggregation
// ---------------------------------------------------------------------------

const historyOrders: PhoneHistoryOrder[] = [
  {
    id: "h1",
    publicId: "ord_h1",
    status: "COMPLETED",
    totalMinor: 10000,
    paidAt: "2026-12-01T10:00:00.000Z",
    createdAt: "2026-12-01T09:00:00.000Z",
    storeId: "s1",
    storeName: "Store One",
  },
  {
    id: "h2",
    publicId: "ord_h2",
    status: "REFUNDED",
    totalMinor: 5000,
    paidAt: "2026-12-02T10:00:00.000Z",
    createdAt: "2026-12-02T09:00:00.000Z",
    storeId: "s1",
    storeName: "Store One",
  },
  {
    id: "h3",
    publicId: "ord_h3",
    status: "PROCESSING",
    totalMinor: 3000,
    paidAt: "2026-12-03T10:00:00.000Z",
    createdAt: "2026-12-03T09:00:00.000Z",
    storeId: "s2",
    storeName: "Store Two",
  },
  {
    id: "h4",
    publicId: "ord_h4",
    status: "PENDING_PAYMENT",
    totalMinor: 2000,
    paidAt: null,
    createdAt: "2026-12-04T09:00:00.000Z",
    storeId: "s1",
    storeName: "Store One",
  },
  {
    id: "h5",
    publicId: "ord_h5",
    status: "CANCELLED",
    totalMinor: 9000,
    paidAt: "2026-12-05T10:00:00.000Z",
    createdAt: "2026-12-05T09:00:00.000Z",
    storeId: "s1",
    storeName: "Store One",
  },
]

const summary = aggregatePhoneHistory(historyOrders)

check(
  "history counts total orders, delivered and returned",
  summary.totalOrders === 5 &&
    summary.deliveredCount === 1 &&
    summary.returnedCount === 1,
  summary
)

check(
  "total spent includes paid completed/processing orders and excludes unpaid/refunded/cancelled",
  summary.totalSpentMinor === 13000 &&
    countsTowardTotalSpent({ status: "COMPLETED", paidAt: "2026-01-01" }) &&
    !countsTowardTotalSpent({ status: "REFUNDED", paidAt: "2026-01-01" }) &&
    !countsTowardTotalSpent({ status: "PENDING_PAYMENT", paidAt: null }),
  summary
)

check(
  "phone history sorts newest first and handles an empty list",
  buildPhoneHistory("+8801712345678", historyOrders).orders[0]?.id === "h5" &&
    aggregatePhoneHistory([]).totalOrders === 0
)

// ---------------------------------------------------------------------------
// Own-store risk scoring
// ---------------------------------------------------------------------------

const clean = computeRiskAssessment({
  totalOrders: 0,
  returnedOrders: 0,
  duplicateFlags: 0,
  incompleteCount: 0,
})

const medium = computeRiskAssessment({
  totalOrders: 4,
  returnedOrders: 1,
  duplicateFlags: 1,
  incompleteCount: 1,
})

const high = computeRiskAssessment({
  totalOrders: 2,
  returnedOrders: 2,
  duplicateFlags: 3,
  incompleteCount: 5,
})

check(
  "empty history scores 0 and low risk",
  clean.score === 0 && clean.level === "LOW" && clean.returnRate === 0,
  clean
)

check(
  "risk combines return rate, duplicate flags and incomplete count",
  medium.score === 33 && medium.level === "MEDIUM" && high.score === 100 && high.level === "HIGH",
  { medium, high }
)

check(
  "risk always carries the own-store-only label and disclaimer",
  medium.scopeLabel === "Own-store history only" &&
    medium.scopeLabel === RISK_SCOPE_LABEL &&
    medium.disclaimer === RISK_DISCLAIMER &&
    medium.disclaimer.toLowerCase().includes("no external data") &&
    medium.factors.length === 3
)

// ---------------------------------------------------------------------------
// Printable invoice / packing label model
// ---------------------------------------------------------------------------

const invoiceModel = buildInvoiceDocumentModel({
  order: {
    publicId: "ord_print1",
    status: "PENDING_PAYMENT",
    currency: "BDT",
    subtotalMinor: 12000,
    discountMinor: 1000,
    couponCode: "EID10",
    totalMinor: 11000,
    paidAt: null,
    createdAt: baseTime,
    customerName: "Rahim",
    customerPhone: "+8801712345678",
    customerEmail: "rahim@example.com",
    customerNotes: "Call before delivery",
  },
  items: [
    {
      id: "i1",
      title: "Panjabi",
      variantLabel: "Large",
      quantity: 2,
      unitPriceMinor: 6000,
      lineTotalMinor: 12000,
      currency: "BDT",
    },
  ],
  store: {
    id: "s1",
    name: "Dhaka Threads",
    subdomain: "dhaka-threads.bikry.store",
    contactEmail: "shop@example.com",
    supportUrl: "https://example.com/help",
    branding: { primaryColor: "#0f766e" },
  },
})

check(
  "printable model exposes COD due prominently from the order total",
  invoiceModel.codDueMinor === 11000 &&
    invoiceModel.totalMinor === 11000 &&
    codDueMinor(11000) === 11000 &&
    codDueMinor(-50) === 0 &&
    invoiceModel.itemCount === 2
)

check(
  "printable labels are Bangla-ready (bilingual entries)",
  INVOICE_LABELS.codDue.bn === "ক্যাশ অন ডেলিভারি বাকি" &&
    INVOICE_LABELS.packingLabel.bn.length > 0 &&
    INVOICE_LABELS.invoice.bn.length > 0
)

check(
  "store branding colour is validated with a safe fallback",
  extractBrandingColor({ primaryColor: "#0f766e" }, "primaryColor", "#111827") ===
    "#0f766e" &&
    extractBrandingColor({ primaryColor: "javascript:alert(1)" }, "primaryColor", "#111827") ===
      "#111827" &&
    extractBrandingColor(null, "primaryColor", "#111827") === "#111827"
)

// ---------------------------------------------------------------------------
// Schemas and checkout block copy
// ---------------------------------------------------------------------------

check(
  "confirmation and call schemas validate state and note length",
  orderConfirmationInputSchema.safeParse({ state: "CONFIRMED", note: "ok" })
    .success &&
    !orderConfirmationInputSchema.safeParse({ state: "NOPE" }).success &&
    orderCallLogInputSchema.safeParse({ note: "no answer" }).success &&
    !orderCallLogInputSchema.safeParse({ note: "x".repeat(2001) }).success
)

check(
  "bulk confirm requires UUIDs and a non-empty selection",
  bulkConfirmInputSchema.safeParse({
    orderIds: ["11111111-1111-4111-8111-111111111111"],
  }).success &&
    !bulkConfirmInputSchema.safeParse({ orderIds: [] }).success &&
    !bulkConfirmInputSchema.safeParse({ orderIds: ["not-a-uuid"] }).success
)

const blocked = blockedPhoneInputSchema.safeParse({
  phone: "01712-345678",
  reason: " repeated fake orders ",
})

check(
  "blocked phone input normalises to +880 and validates reason",
  blocked.success &&
    blocked.data.phone === "+8801712345678" &&
    blocked.data.reason === "repeated fake orders" &&
    !blockedPhoneInputSchema.safeParse({ phone: "+15550000000" }).success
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
  "duplicate window setting is optional for existing callers and bounded when present",
  storeSettingsSchema.safeParse(baseSettings).success &&
    storeSettingsSchema.safeParse({
      ...baseSettings,
      duplicateWindowMinutes: 120,
    }).success &&
    !storeSettingsSchema.safeParse({
      ...baseSettings,
      duplicateWindowMinutes: 0,
    }).success &&
    !storeSettingsSchema.safeParse({
      ...baseSettings,
      duplicateWindowMinutes: 50000,
    }).success
)

check(
  "checkout maps the blocked-phone error P0037 to actionable copy",
  checkoutErrorMessage("P0037").toLowerCase().includes("phone") &&
    checkoutErrorMessage("P0037").toLowerCase().includes("cannot")
)

finish("orderops")
