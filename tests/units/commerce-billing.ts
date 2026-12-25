/**
 * Phase C2 money paths: commerce, payments, billing, entitlements and plans.
 *
 * Mocked - no Postgres, no Next request context, no network. Every SQL-touching
 * assertion runs through a fake query client that records the SQL text and bind
 * parameters, so the logic layer is exercised without a database:
 * - bound workspace/store parameters and cross-tenant denials
 * - PostgREST semantics replaced explicitly (exact count, maybeSingle, scalar RPC)
 * - webhook replay/idempotency and amount/order matching logic
 * - non-BDT rejection at the currency guard
 * - entitlement/usage coercion and plan catalogue mapping
 *
 * Real SQL execution (RLS, state transitions, idempotent unique indexes) is
 * covered separately by `pnpm check:commerce:apply` on PGlite.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import {
  getCommerceSummaryFromDb,
  getCustomerDetailFromDb,
  getOrderDetailFromDb,
  getStorefrontOrderFromDb,
  isOrderWithheldFromDb,
  listCustomersFromDb,
  listOrdersFromDb,
  requestOrderRefundFromDb,
  settleOrderRefundFromDb,
  updateCustomerNotesFromDb,
  updateOrderFulfillmentFromDb,
} from "../../lib/commerce/repository.ts"
import {
  consumeCheckoutAttemptFromDb,
  createCheckoutOrderFromDb,
  createPaymentAttemptFromDb,
  markPaymentAttemptPendingFromDb,
  processOrderPaymentResult,
  type PaymentAttemptRecord,
} from "../../lib/commerce/payments.ts"
import {
  changeWorkspacePlanFromDb,
  createPlatformPaymentAttemptFromDb,
  getBillingSummaryFromDb,
  getSubscriptionAccessBlockedFromDb,
  getSubscriptionPlanStateFromDb,
  listWorkspaceInvoicesFromDb,
  markPlatformPaymentAttemptPendingFromDb,
  processPlatformPaymentResult,
} from "../../lib/billing/repository.ts"
import {
  canUseFeatureFromDb,
  checkSectionOwnershipFromDb,
  commitUsageFromDb,
  getEntitlementFromDb,
  getLimitFromDb,
  getUsageFromDb,
  releaseUsageFromDb,
  reserveUsageFromDb,
} from "../../lib/entitlements/repository.ts"
import {
  buildPublicPlans,
  queryActivePrices,
  queryFeatureDefinitions,
  queryPlanEntitlements,
  queryPublishedPlans,
  queryPublishedVersions,
  type PlanCatalogueRow,
} from "../../lib/plans/catalogue.ts"
import { paymentCurrencyError } from "../../lib/payments/currency.ts"
import type { PaymentResult } from "../../lib/payments/types.ts"

const { check, finish } = createChecker()

type Call = { text: string; params: unknown[] }
type Handler = (call: Call) => { rows: unknown[] }

function fakeClient(handler: Handler): {
  client: QueryClient
  calls: Call[]
} {
  const calls: Call[] = []

  const client: QueryClient = {
    async query(text, params) {
      const call = { text, params: params ?? [] }
      calls.push(call)
      return handler(call)
    },
  }

  return { client, calls }
}

function pgError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function silentErrors<T>(run: () => Promise<T>): Promise<T> {
  const original = console.error
  console.error = () => {}
  return run().finally(() => {
    console.error = original
  })
}

const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const U1 = "11111111-1111-4111-8111-111111111111"
const O1 = "d1111111-1111-4111-8111-111111111111"
const C1 = "e1111111-1111-4111-8111-111111111111"
const S1 = "f1111111-1111-4111-8111-111111111111"

const paymentResult = (overrides: Partial<PaymentResult> = {}): PaymentResult => ({
  providerEventId: "evt-1",
  providerReference: "BKREF1",
  outcome: "SUCCEEDED",
  providerTransactionId: "txn-1",
  amountMinor: 9500,
  currency: "BDT",
  eventType: "payment.succeeded",
  payload: { ok: true },
  ...overrides,
})

async function main() {
  // -------------------------------------------------------------------------
  // Commerce reads: fake query client, bound params, date normalisation
  // -------------------------------------------------------------------------

  const hostileWorkspace = "ws-' OR '1'='1"
  const summaryFake = fakeClient(({ text }) => {
    if (text.includes("workspace_commerce_summary")) {
      return {
        rows: [
          {
            orders_total: 3,
            orders_awaiting_payment: 1,
            orders_paid: 2,
            orders_withheld: 0,
            customers_total: 2,
            revenue_by_currency: { BDT: 290000 },
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const summary = await getCommerceSummaryFromDb(
    summaryFake.client,
    hostileWorkspace
  )

  check(
    "commerce summary maps the aggregate row and binds workspace as a parameter",
    summary.ordersTotal === 3 &&
      summary.ordersAwaitingPayment === 1 &&
      summary.ordersPaid === 2 &&
      summary.customersTotal === 2 &&
      summary.revenueByCurrency.BDT === 290000 &&
      summaryFake.calls[0]?.text ===
        "SELECT * FROM workspace_commerce_summary($1)" &&
      summaryFake.calls[0]?.params[0] === hostileWorkspace &&
      !summaryFake.calls[0]?.text.includes(hostileWorkspace),
    summaryFake.calls
  )

  const failureSummaryFake = fakeClient(() => {
    throw pgError("42501", "Not authorized for this workspace")
  })
  const deniedSummary = await getCommerceSummaryFromDb(
    failureSummaryFake.client,
    W2
  )
  check(
    "commerce summary falls back to zeros when the workspace is denied",
    deniedSummary.ordersTotal === 0 &&
      deniedSummary.ordersPaid === 0 &&
      Object.keys(deniedSummary.revenueByCurrency).length === 0,
    deniedSummary
  )

  const ordersFake = fakeClient(({ text, params }) => {
    if (text.includes("count(*)::int as total")) {
      return { rows: [{ total: params[0] === W1 ? 1 : 0 }] }
    }

    if (text.includes("left join public.stores s")) {
      if (params[0] !== W1) {
        return { rows: [] }
      }

      return {
        rows: [
          {
            id: O1,
            public_id: "ord_1",
            status: "PAID",
            currency: "BDT",
            total_minor: 9500,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            paid_at: new Date("2026-12-24T10:05:00.000Z"),
            customer_name: "Alice",
            customer_email: "alice@example.bd",
            store_name: "Store One",
          },
        ],
      }
    }

    throw new Error(`unexpected SQL: ${text}`)
  })

  const listed = await listOrdersFromDb(ordersFake.client, W1, {
    status: "PAID",
    limit: 10,
    offset: 5,
  })
  const pageCall = ordersFake.calls.find((call) =>
    call.text.includes("left join public.stores s")
  )

  check(
    "order list maps rows, normalises timestamps and preserves exact total count",
    listed.total === 1 &&
      listed.orders.length === 1 &&
      listed.orders[0]?.publicId === "ord_1" &&
      listed.orders[0]?.storeName === "Store One" &&
      listed.orders[0]?.createdAt === "2026-12-24T10:00:00.000Z" &&
      listed.orders[0]?.paidAt === "2026-12-24T10:05:00.000Z",
    listed
  )
  check(
    "order list binds workspace, status, limit and offset and filters in SQL",
    pageCall?.params[0] === W1 &&
      pageCall?.params[1] === "PAID" &&
      pageCall?.params[2] === 10 &&
      pageCall?.params[3] === 5 &&
      pageCall?.text.includes("o.workspace_id = $1") &&
      pageCall?.text.includes("o.status = $2") &&
      pageCall?.text.includes("limit $3 offset $4"),
    pageCall
  )

  const crossOrders = await listOrdersFromDb(ordersFake.client, W2)
  check(
    "order list for another workspace returns empty (cross-tenant denial)",
    crossOrders.orders.length === 0 && crossOrders.total === 0,
    crossOrders
  )

  const detailFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.orders") && text.includes("workspace_id = $1")) {
      if (params[0] !== W1 || params[1] !== O1) {
        return { rows: [] }
      }
      return {
        rows: [
          {
            id: O1,
            workspace_id: W1,
            store_id: S1,
            customer_id: C1,
            public_id: "ord_1",
            status: "PAID",
            currency: "BDT",
            subtotal_minor: 9500,
            total_minor: 9500,
            customer_email: "alice@example.bd",
            customer_name: "Alice",
            customer_phone: null,
            customer_notes: null,
            consent: {},
            usage_reservation_id: null,
            idempotency_key: "idem-1",
            paid_at: new Date("2026-12-24T10:05:00.000Z"),
            failed_at: null,
            cancelled_at: null,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:05:00.000Z"),
            order_sequence: 1,
            period_start: new Date("2026-12-01T00:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.order_items")) {
      return {
        rows: [
          {
            id: "i1",
            workspace_id: W1,
            order_id: O1,
            store_id: S1,
            product_id: null,
            variant_id: null,
            title: "Shirt",
            variant_label: null,
            quantity: 1,
            unit_price_minor: 9500,
            line_total_minor: 9500,
            currency: "BDT",
            created_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.order_status_history")) {
      return {
        rows: [
          {
            id: "h2",
            workspace_id: W1,
            order_id: O1,
            from_status: "PENDING_PAYMENT",
            to_status: "PAID",
            reason: "Payment confirmed",
            changed_by: null,
            created_at: new Date("2026-12-24T10:05:00.000Z"),
          },
          {
            id: "h1",
            workspace_id: W1,
            order_id: O1,
            from_status: null,
            to_status: "PENDING_PAYMENT",
            reason: "Order created",
            changed_by: null,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.payment_attempts")) {
      return {
        rows: [
          {
            id: "p1",
            workspace_id: W1,
            store_id: S1,
            order_id: O1,
            provider_key: "uddoktapay",
            provider_reference: "BKREF1",
            status: "PENDING",
            amount_minor: 9500,
            currency: "BDT",
            return_url: "https://shop.example.bd/order/ord_1",
            cancel_url: null,
            provider_metadata: {},
            idempotency_key: "idem-1:uddoktapay",
            expires_at: null,
            completed_at: null,
            created_at: new Date("2026-12-24T10:01:00.000Z"),
            updated_at: new Date("2026-12-24T10:01:00.000Z"),
            provider_transaction_id: null,
          },
        ],
      }
    }
    if (text.includes("from public.order_refunds")) {
      return { rows: [] }
    }
    if (text.includes("from public.customers")) {
      return {
        rows: [
          {
            id: C1,
            name: "Alice",
            email: "alice@example.bd",
            phone: "+8801700000000",
            notes: null,
          },
        ],
      }
    }
    if (text.includes("from public.stores")) {
      return {
        rows: [{ id: S1, name: "Store One", subdomain: "storeone" }],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const detail = await getOrderDetailFromDb(detailFake.client, W1, O1)
  check(
    "order detail assembles items, sorted history/attempts, customer and store",
    detail !== null &&
      detail.order.created_at === "2026-12-24T10:00:00.000Z" &&
      detail.items.length === 1 &&
      detail.history[0]?.id === "h1" &&
      detail.attempts[0]?.id === "p1" &&
      detail.customer?.email === "alice@example.bd" &&
      detail.store?.name === "Store One",
    detail
  )
  check(
    "order detail queries bind workspace and order id (every child table scoped)",
    detailFake.calls.every(
      (call) =>
        call.params[0] === W1 &&
        (call.params[1] === O1 || call.params[1] === C1 || call.params[1] === S1)
    ),
    detailFake.calls
  )

  const crossDetail = await getOrderDetailFromDb(detailFake.client, W2, O1)
  check(
    "order detail for another workspace returns null (cross-tenant denial)",
    crossDetail === null,
    crossDetail
  )

  const withheldFake = fakeClient(({ text }) => {
    if (text.includes("is_order_withheld")) {
      return { rows: [{ is_order_withheld: true }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const deniedWithheldFake = fakeClient(() => {
    throw pgError("42501", "Not authorized for this workspace")
  })
  check(
    "is_order_withheld maps the scalar RPC and fails closed to false",
    (await isOrderWithheldFromDb(withheldFake.client, O1)) === true &&
      (await isOrderWithheldFromDb(deniedWithheldFake.client, O1)) === false
  )

  const customersFake = fakeClient(({ text, params }) => {
    if (text.includes("count(*)::int as total")) {
      return { rows: [{ total: params[0] === W1 ? 1 : 0 }] }
    }
    if (text.includes("from public.customers c")) {
      if (params[0] !== W1) return { rows: [] }
      return {
        rows: [
          {
            id: C1,
            name: "Alice",
            email: "alice@example.bd",
            phone: null,
            created_at: new Date("2026-12-24T09:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("customer_id = any($2::uuid[])")) {
      return {
        rows: [
          {
            customer_id: C1,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const customers = await listCustomersFromDb(customersFake.client, W1, {
    search: "ALICE",
  })
  const customerSearchCall = customersFake.calls.find((call) =>
    call.text.includes("ilike")
  )
  check(
    "customer list aggregates order counts and binds the search pattern",
    customers.total === 1 &&
      customers.customers[0]?.orderCount === 1 &&
      customers.customers[0]?.createdAt === "2026-12-24T09:00:00.000Z" &&
      customers.customers[0]?.lastOrderAt === "2026-12-24T10:00:00.000Z" &&
      customerSearchCall?.params[1] === "%alice%" &&
      customerSearchCall?.text.includes("c.email_normalized ilike $2"),
    { customers, customerSearchCall }
  )
  const crossCustomers = await listCustomersFromDb(customersFake.client, W2)
  check(
    "customer list for another workspace returns empty",
    crossCustomers.customers.length === 0 && crossCustomers.total === 0,
    crossCustomers
  )

  const customerDetailFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.customers")) {
      if (params[0] !== W1) return { rows: [] }
      return {
        rows: [
          {
            id: C1,
            workspace_id: W1,
            email: "alice@example.bd",
            email_normalized: "alice@example.bd",
            name: "Alice",
            phone: null,
            notes: null,
            created_at: new Date("2026-12-24T09:00:00.000Z"),
            updated_at: new Date("2026-12-24T09:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("left join public.stores s")) {
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const customerDetail = await getCustomerDetailFromDb(
    customerDetailFake.client,
    W1,
    C1
  )
  const crossCustomerDetail = await getCustomerDetailFromDb(
    customerDetailFake.client,
    W2,
    C1
  )
  check(
    "customer detail maps the row and denies another workspace",
    customerDetail?.customer.email === "alice@example.bd" &&
      customerDetail.customer.created_at === "2026-12-24T09:00:00.000Z" &&
      crossCustomerDetail === null,
    { customerDetail, crossCustomerDetail }
  )

  const notesFake = fakeClient(({ text, params }) => {
    if (text.startsWith("update public.customers")) {
      if (params[0] === W1 && params[1] === C1) {
        return { rows: [{ id: C1 }] }
      }
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const hostileNote = "note '); drop table customers;--"
  const notesOk = await updateCustomerNotesFromDb(
    notesFake.client,
    W1,
    C1,
    hostileNote
  )
  const notesDenied = await updateCustomerNotesFromDb(
    notesFake.client,
    W2,
    C1,
    "x"
  )
  const notesErrorFake = fakeClient(() => {
    throw pgError("42501", "permission denied")
  })
  const notesError = await updateCustomerNotesFromDb(
    notesErrorFake.client,
    W1,
    C1,
    "x"
  )
  check(
    "customer notes update is workspace+id scoped, binds the note, and distinguishes denial from error",
    notesOk.ok &&
      !notesDenied.ok &&
      notesDenied.reason === "not_found" &&
      !notesError.ok &&
      notesError.reason === "error" &&
      notesFake.calls[0]?.params[0] === W1 &&
      notesFake.calls[0]?.params[1] === C1 &&
      notesFake.calls[0]?.params[2] === hostileNote &&
      !notesFake.calls[0]?.text.includes(hostileNote),
    notesFake.calls
  )

  // -------------------------------------------------------------------------
  // Commerce writes: fulfillment + refund request/settle
  // -------------------------------------------------------------------------

  const fulfillmentFake = fakeClient(({ text, params }) => {
    if (text.includes("select workspace_id") && text.includes("from public.orders")) {
      return { rows: params[0] === O1 && params[1] === W1 ? [{ workspace_id: W1 }] : [] }
    }
    if (text.includes("update_order_fulfillment")) {
      return { rows: [{ id: O1 }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const fulfilled = await updateOrderFulfillmentFromDb(
    fulfillmentFake.client,
    W1,
    O1,
    "PROCESSING",
    "packing"
  )
  const fulfillmentCross = await updateOrderFulfillmentFromDb(
    fulfillmentFake.client,
    W2,
    O1,
    "PROCESSING",
    null
  )
  const fulfillmentErrorFake = fakeClient(({ text }) => {
    if (text.includes("select workspace_id")) {
      return { rows: [{ workspace_id: W1 }] }
    }
    throw pgError("P0019", "Cannot move an order from PAID to PROCESSING")
  })
  const fulfillmentError = await updateOrderFulfillmentFromDb(
    fulfillmentErrorFake.client,
    W1,
    O1,
    "PROCESSING",
    null
  )
  check(
    "fulfillment checks workspace scope, maps P0019, and denies cross-workspace",
    fulfilled.ok &&
      !fulfillmentCross.ok &&
      fulfillmentCross.code === "42501" &&
      !fulfillmentError.ok &&
      fulfillmentError.code === "P0019"
  )

  const refundRow = {
    id: "r1",
    workspace_id: W1,
    store_id: S1,
    order_id: O1,
    payment_attempt_id: "p1",
    provider_key: "test_gateway",
    provider_reference: "test_ref",
    refund_reference: "RF1",
    provider_refund_id: null,
    provider_transaction_id: "txn-1",
    amount_minor: 9500,
    currency: "BDT",
    status: "PENDING",
    reason: "damaged",
    previous_order_status: "PAID",
    requested_by: U1,
    last_error: null,
    completed_at: null,
    created_at: new Date("2026-12-24T11:00:00.000Z"),
    updated_at: new Date("2026-12-24T11:00:00.000Z"),
  }
  const refundFake = fakeClient(({ text, params }) => {
    if (text.includes("select workspace_id") && text.includes("from public.orders")) {
      return { rows: params[0] === O1 && params[1] === W1 ? [{ workspace_id: W1 }] : [] }
    }
    if (text.includes("request_order_refund")) {
      return { rows: [refundRow] }
    }
    if (text.includes("settle_order_refund")) {
      return { rows: [{ id: O1 }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const refundRequested = await requestOrderRefundFromDb(
    refundFake.client,
    W1,
    O1,
    "damaged",
    U1
  )
  const refundCross = await requestOrderRefundFromDb(
    refundFake.client,
    W2,
    O1,
    "damaged",
    U1
  )
  await settleOrderRefundFromDb(refundFake.client, "r1", {
    outcome: "REFUNDED",
    reportedRefundId: "prov_r1",
  })
  const settleCall = refundFake.calls.find((call) =>
    call.text.includes("settle_order_refund")
  )
  check(
    "refund request is workspace-scoped, user id is bound, and settle passes nulls explicitly",
    refundRequested.ok &&
      refundRequested.refund.created_at === "2026-12-24T11:00:00.000Z" &&
      !refundCross.ok &&
      refundCross.code === "42501" &&
      settleCall?.params[0] === "r1" &&
      settleCall?.params[1] === "prov_r1" &&
      settleCall?.params[2] === "REFUNDED" &&
      settleCall?.params[3] === null
  )

  // -------------------------------------------------------------------------
  // Checkout RPCs and payment flow simulation (fake query client)
  // -------------------------------------------------------------------------

  const checkoutFake = fakeClient(({ text, params }) => {
    if (text.includes("consume_auth_attempt")) {
      return { rows: [{ consume_auth_attempt: params[0] === "allowed" }] }
    }
    if (text.includes("create_order")) {
      return {
        rows: [
          {
            id: O1,
            public_id: "ord_1",
            total_minor: 9500,
            currency: "BDT",
          },
        ],
      }
    }
    if (text.includes("create_payment_attempt")) {
      return {
        rows: [
          {
            id: "p1",
            status: "CREATED",
            amount_minor: 9500,
            currency: "BDT",
          },
        ],
      }
    }
    if (text.includes("mark_payment_attempt_pending")) {
      return { rows: [{ id: "p1" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const throttleAllowed = await consumeCheckoutAttemptFromDb(
    checkoutFake.client,
    "allowed",
    10,
    300
  )
  const throttleBlocked = await consumeCheckoutAttemptFromDb(
    checkoutFake.client,
    "blocked",
    10,
    300
  )
  const createdOrder = await createCheckoutOrderFromDb(checkoutFake.client, {
    storeId: S1,
    quantity: 1,
    customerData: {
      name: "Alice",
      email: "alice@example.bd",
      phone: "+8801700000000",
      notes: "",
      consent: { marketing: true },
    },
    idempotencyKey: "idem-1",
  })
  const createdAttempt = await createPaymentAttemptFromDb(checkoutFake.client, {
    orderId: O1,
    providerKey: "uddoktapay",
    idempotencyKey: "idem-1:uddoktapay",
    returnUrl: "https://shop.example.bd/order/ord_1",
    cancelUrl: "https://shop.example.bd/order/ord_1",
  })
  await markPaymentAttemptPendingFromDb(
    checkoutFake.client,
    "p1",
    "BKREF1",
    { provider: "uddoktapay", test: false }
  )
  const createOrderCall = checkoutFake.calls.find((call) =>
    call.text.includes("create_order(")
  )
  check(
    "checkout RPC wrappers unwrap scalars/composites and bind every argument",
    throttleAllowed &&
      !throttleBlocked &&
      createdOrder.id === O1 &&
      createdOrder.public_id === "ord_1" &&
      createdAttempt.status === "CREATED" &&
      createOrderCall?.params[0] === S1 &&
      createOrderCall?.params[1] === 1 &&
      createOrderCall?.params[3] === null &&
      createOrderCall?.params[4] === "idem-1",
    createOrderCall
  )

  interface SimState {
    attempts: PaymentAttemptRecord[]
    orders: Map<string, { id: string; status: string }>
    events: Map<string, string | null>
    platformAttempts: Array<{
      id: string
      invoice_id: string | null
      workspace_id: string
      provider_key: string
      provider_reference: string | null
      status: string
      amount_minor: number
      currency: string
      return_url: string | null
    }>
    invoices: Map<string, { id: string; status: string; subscriptionStatus: string }>
    platformEvents: Map<string, string | null>
  }

  function paymentSimulation(
    state: SimState
  ): { client: QueryClient; calls: Call[] } & SimState {
    const fake = fakeClient(({ text, params }) => {
      if (
        text.includes("from public.payment_attempts") &&
        text.includes("provider_reference = $2")
      ) {
        const attempt = state.attempts.find(
          (candidate) =>
            candidate.provider_key === params[0] &&
            candidate.provider_reference === params[1]
        )
        return { rows: attempt ? [attempt] : [] }
      }

      if (text.includes("FROM apply_payment_result(")) {
        const [
          providerKey,
          eventId,
          reference,
          outcome,
          reportedAmountMinor,
          reportedCurrency,
        ] = params as [
          string,
          string,
          string,
          string,
          number | null,
          string | null,
        ]
        const attempt = state.attempts.find(
          (candidate) =>
            candidate.provider_key === providerKey &&
            candidate.provider_reference === reference
        )
        if (!attempt) {
          throw pgError("P0016", "No payment attempt matches that reference")
        }
        const order = state.orders.get(attempt.order_id)
        if (!order) throw pgError("P0016", "No order")
        const eventKey = `${providerKey}:${eventId}`

        if (state.events.has(eventKey)) {
          return {
            rows: [
              {
                order_id: order.id,
                order_status: order.status,
                applied: false,
                rejection_reason: null,
              },
            ],
          }
        }
        state.events.set(eventKey, null)

        if (
          outcome === "SUCCEEDED" &&
          (reportedAmountMinor !== attempt.amount_minor ||
            (reportedCurrency ?? "").trim().toUpperCase() !== attempt.currency)
        ) {
          const reason = "Reported amount or currency did not match the attempt"
          state.events.set(eventKey, reason)
          return {
            rows: [
              {
                order_id: order.id,
                order_status: order.status,
                applied: false,
                rejection_reason: reason,
              },
            ],
          }
        }

        if (outcome === "SUCCEEDED" && order.status === "PENDING_PAYMENT") {
          order.status = "PAID"
        }

        return {
          rows: [
            {
              order_id: order.id,
              order_status: order.status,
              applied: true,
              rejection_reason: null,
            },
          ],
        }
      }

      if (
        text.includes("from public.platform_payment_attempts") &&
        text.includes("provider_reference = $2")
      ) {
        const attempt = state.platformAttempts.find(
          (candidate) =>
            candidate.provider_key === params[0] &&
            candidate.provider_reference === params[1]
        )
        return { rows: attempt ? [attempt] : [] }
      }

      if (text.includes("FROM apply_platform_payment_result(")) {
        const [
          providerKey,
          eventId,
          reference,
          outcome,
          reportedAmountMinor,
          reportedCurrency,
        ] = params as [
          string,
          string,
          string,
          string,
          number | null,
          string | null,
        ]
        const attempt = state.platformAttempts.find(
          (candidate) =>
            candidate.provider_key === providerKey &&
            candidate.provider_reference === reference
        )
        if (!attempt) {
          return {
            rows: [
              {
                invoice_id: null,
                applied: false,
                rejection_reason: "Unknown payment reference",
                subscription_status: null,
              },
            ],
          }
        }
        const invoice = attempt.invoice_id
          ? state.invoices.get(attempt.invoice_id)
          : undefined
        const eventKey = `${providerKey}:${eventId}`

        if (state.platformEvents.has(eventKey)) {
          return {
            rows: [
              {
                invoice_id: attempt.invoice_id,
                applied: false,
                rejection_reason: "This event was already applied",
                subscription_status: invoice?.subscriptionStatus ?? null,
              },
            ],
          }
        }
        state.platformEvents.set(eventKey, null)

        if (outcome === "SUCCEEDED") {
          if (
            reportedAmountMinor !== null &&
            reportedAmountMinor !== attempt.amount_minor
          ) {
            const reason = "The reported amount does not match the invoice"
            state.platformEvents.set(eventKey, reason)
            return {
              rows: [
                {
                  invoice_id: attempt.invoice_id,
                  applied: false,
                  rejection_reason: reason,
                  subscription_status: invoice?.subscriptionStatus ?? null,
                },
              ],
            }
          }
          if (
            reportedCurrency !== null &&
            (reportedCurrency ?? "").trim().toUpperCase() !== attempt.currency
          ) {
            const reason = "The reported currency does not match the invoice"
            state.platformEvents.set(eventKey, reason)
            return {
              rows: [
                {
                  invoice_id: attempt.invoice_id,
                  applied: false,
                  rejection_reason: reason,
                  subscription_status: invoice?.subscriptionStatus ?? null,
                },
              ],
            }
          }
          if (invoice) {
            invoice.status = "PAID"
            invoice.subscriptionStatus = "ACTIVE"
          }
        }

        return {
          rows: [
            {
              invoice_id: attempt.invoice_id,
              applied: outcome === "SUCCEEDED",
              rejection_reason: null,
              subscription_status: invoice?.subscriptionStatus ?? null,
            },
          ],
        }
      }

      throw new Error(`unexpected SQL: ${text}`)
    })

    return { ...fake, ...state }
  }

  const attempt: PaymentAttemptRecord = {
    id: "p1",
    order_id: O1,
    workspace_id: W1,
    store_id: S1,
    provider_key: "uddoktapay",
    provider_reference: "BKREF1",
    status: "PENDING",
    amount_minor: 9500,
    currency: "BDT",
    return_url: "https://shop.example.bd/order/ord_1",
  }
  const sim = paymentSimulation({
    attempts: [attempt],
    orders: new Map([[O1, { id: O1, status: "PENDING_PAYMENT" }]]),
    events: new Map(),
    platformAttempts: [],
    invoices: new Map(),
    platformEvents: new Map(),
  })

  const firstApply = await processOrderPaymentResult(sim.client, {
    providerKey: "uddoktapay",
    result: paymentResult(),
    reportedFromAttempt: false,
  })
  const replayApply = await processOrderPaymentResult(sim.client, {
    providerKey: "uddoktapay",
    result: paymentResult(),
    reportedFromAttempt: false,
  })
  const unknownApply = await processOrderPaymentResult(sim.client, {
    providerKey: "uddoktapay",
    result: paymentResult({ providerReference: "missing" }),
    reportedFromAttempt: false,
  })

  check(
    "store webhook success pays the order once and a replayed event id is idempotent",
    firstApply.kind === "processed" &&
      firstApply.outcome.applied === true &&
      firstApply.outcome.order_status === "PAID" &&
      replayApply.kind === "processed" &&
      replayApply.outcome.applied === false &&
      replayApply.outcome.order_status === "PAID" &&
      sim.calls.filter((call) => call.text.includes("apply_payment_result")).length === 2 &&
      sim.events.size === 1 &&
      unknownApply.kind === "unknown_reference",
    { firstApply, replayApply, unknownApply, events: [...sim.events] }
  )

  const mismatchSim = paymentSimulation({
    attempts: [attempt],
    orders: new Map([[O1, { id: O1, status: "PENDING_PAYMENT" }]]),
    events: new Map(),
    platformAttempts: [],
    invoices: new Map(),
    platformEvents: new Map(),
  })
  const mismatchApply = await processOrderPaymentResult(mismatchSim.client, {
    providerKey: "uddoktapay",
    result: paymentResult({ amountMinor: 9499, providerEventId: "evt-bad" }),
    reportedFromAttempt: false,
  })
  const nullAmountApply = await processOrderPaymentResult(mismatchSim.client, {
    providerKey: "uddoktapay",
    result: paymentResult({
      amountMinor: null,
      providerEventId: "evt-null",
    }),
    reportedFromAttempt: false,
  })
  check(
    "store webhook amount mismatch (including unreported amount) is rejected and leaves the order pending",
    mismatchApply.kind === "processed" &&
      mismatchApply.outcome.applied === false &&
      mismatchApply.outcome.rejection_reason ===
        "Reported amount or currency did not match the attempt" &&
      mismatchApply.outcome.order_status === "PENDING_PAYMENT" &&
      nullAmountApply.kind === "processed" &&
      nullAmountApply.outcome.applied === false &&
      mismatchSim.orders.get(O1)?.status === "PENDING_PAYMENT",
    { mismatchApply, nullAmountApply }
  )

  const fallbackSim = paymentSimulation({
    attempts: [attempt],
    orders: new Map([[O1, { id: O1, status: "PENDING_PAYMENT" }]]),
    events: new Map(),
    platformAttempts: [],
    invoices: new Map(),
    platformEvents: new Map(),
  })
  const testConfirmApply = await processOrderPaymentResult(fallbackSim.client, {
    providerKey: "uddoktapay",
    result: paymentResult({
      amountMinor: null,
      currency: null,
      providerEventId: "evt-test",
    }),
    reportedFromAttempt: true,
  })
  check(
    "test-gateway confirm uses the attempt's own amount/currency",
    testConfirmApply.kind === "processed" &&
      testConfirmApply.outcome.applied === true &&
      fallbackSim.orders.get(O1)?.status === "PAID",
    testConfirmApply
  )

  const platformAttempt = {
    id: "pa1",
    invoice_id: "inv1",
    workspace_id: W1,
    provider_key: "uddoktapay",
    provider_reference: "PLREF1",
    status: "PENDING",
    amount_minor: 290000,
    currency: "BDT",
    return_url: "https://app.example.bd/billing/one?payment=return",
  }
  const platformSim = paymentSimulation({
    attempts: [],
    orders: new Map(),
    events: new Map(),
    platformAttempts: [platformAttempt],
    invoices: new Map([
      ["inv1", { id: "inv1", status: "OPEN", subscriptionStatus: "TRIALING" }],
    ]),
    platformEvents: new Map(),
  })

  const platformFirst = await processPlatformPaymentResult(platformSim.client, {
    providerKey: "uddoktapay",
    result: paymentResult({
      providerReference: "PLREF1",
      amountMinor: 290000,
      providerEventId: "pe-1",
    }),
  })
  const platformReplay = await processPlatformPaymentResult(platformSim.client, {
    providerKey: "uddoktapay",
    result: paymentResult({
      providerReference: "PLREF1",
      amountMinor: 290000,
      providerEventId: "pe-1",
    }),
  })
  check(
    "platform payment success settles the invoice and replay is idempotent",
    platformFirst.kind === "processed" &&
      platformFirst.outcome.applied === true &&
      platformFirst.outcome.subscription_status === "ACTIVE" &&
      platformReplay.kind === "processed" &&
      platformReplay.outcome.applied === false &&
      platformReplay.outcome.rejection_reason === "This event was already applied" &&
      platformSim.invoices.get("inv1")?.status === "PAID" &&
      platformSim.platformEvents.size === 1,
    { platformFirst, platformReplay }
  )

  const platformMismatchSim = paymentSimulation({
    attempts: [],
    orders: new Map(),
    events: new Map(),
    platformAttempts: [platformAttempt],
    invoices: new Map([
      ["inv1", { id: "inv1", status: "OPEN", subscriptionStatus: "TRIALING" }],
    ]),
    platformEvents: new Map(),
  })
  const platformMismatch = await processPlatformPaymentResult(
    platformMismatchSim.client,
    {
      providerKey: "uddoktapay",
      result: paymentResult({
        providerReference: "PLREF1",
        amountMinor: 289999,
        providerEventId: "pe-bad",
      }),
    }
  )
  check(
    "platform payment amount mismatch is rejected and the invoice stays open",
    platformMismatch.kind === "processed" &&
      platformMismatch.outcome.applied === false &&
      platformMismatch.outcome.rejection_reason ===
        "The reported amount does not match the invoice" &&
      platformMismatchSim.invoices.get("inv1")?.status === "OPEN",
    platformMismatch
  )

  // -------------------------------------------------------------------------
  // Billing repository: plan change, attempts, page reads
  // -------------------------------------------------------------------------

  const billingFake = fakeClient(({ text }) => {
    if (text.includes("change_workspace_plan")) {
      return {
        rows: [
          {
            outcome: "APPLIED",
            status: "TRIALING",
            invoice_id: "inv1",
            amount_minor: 290000,
            effective_at: new Date("2027-01-24T00:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("create_platform_payment_attempt")) {
      return {
        rows: [
          {
            id: "pa1",
            amount_minor: 290000,
            currency: "BDT",
            idempotency_key: "billing:inv1:fixed",
          },
        ],
      }
    }
    if (text.includes("mark_platform_payment_attempt_pending")) {
      return { rows: [{ id: "pa1" }] }
    }
    if (text.includes("subscription_billing_summary")) {
      return {
        rows: [
          {
            status: "TRIALING",
            billing_interval: "MONTHLY",
            current_period_end: new Date("2027-01-24T00:00:00.000Z"),
            cancels_at: null,
            plan_name: "Standard",
            next_invoice_id: "inv1",
            next_invoice_number: "INV-1",
            next_amount_minor: 290000,
            next_currency: "BDT",
            next_due_at: null,
          },
        ],
      }
    }
    if (text.includes("workspace_invoices")) {
      return {
        rows: [
          {
            id: "inv1",
            number: "INV-1",
            status: "OPEN",
            currency: "BDT",
            total_minor: 290000,
            period_start: new Date("2027-01-24T00:00:00.000Z"),
            period_end: new Date("2027-02-24T00:00:00.000Z"),
            issued_at: new Date("2026-12-24T00:00:00.000Z"),
            due_at: new Date("2027-01-24T00:00:00.000Z"),
            paid_at: null,
          },
        ],
      }
    }
    if (text.includes("from public.subscriptions s")) {
      return {
        rows: [
          {
            plan_key: "STANDARD",
            scheduled_change_at: null,
          },
        ],
      }
    }
    if (text.includes("subscription_access_blocked")) {
      return { rows: [{ subscription_access_blocked: false }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const planChange = await changeWorkspacePlanFromDb(
    billingFake.client,
    W1,
    "STANDARD",
    "MONTHLY"
  )
  const createdPlatformAttempt = await createPlatformPaymentAttemptFromDb(
    billingFake.client,
    {
      invoiceId: "inv1",
      providerKey: "uddoktapay",
      idempotencyKey: "billing:inv1:fixed",
      returnUrl: "https://app.example.bd/billing/one?payment=return",
      cancelUrl: "https://app.example.bd/billing/one?payment=cancelled",
    }
  )
  await markPlatformPaymentAttemptPendingFromDb(
    billingFake.client,
    "pa1",
    "PLREF1",
    {}
  )
  const billingSummary = await getBillingSummaryFromDb(billingFake.client, W1)
  const invoices = await listWorkspaceInvoicesFromDb(billingFake.client, W1)
  const planState = await getSubscriptionPlanStateFromDb(billingFake.client, W1)
  const blocked = await getSubscriptionAccessBlockedFromDb(
    billingFake.client,
    W1
  )

  check(
    "billing repository maps plan change, attempts and summary timestamps",
    planChange?.outcome === "APPLIED" &&
      planChange.status === "TRIALING" &&
      planChange.effectiveAt === "2027-01-24T00:00:00.000Z" &&
      planChange.amountMinor === 290000 &&
      createdPlatformAttempt.id === "pa1" &&
      billingSummary?.current_period_end === "2027-01-24T00:00:00.000Z" &&
      billingSummary.next_amount_minor === 290000 &&
      invoices[0]?.period_start === "2027-01-24T00:00:00.000Z" &&
      invoices[0]?.paid_at === null &&
      planState.currentPlanKey === "STANDARD" &&
      planState.scheduledAt === null &&
      blocked === false
  )

  // -------------------------------------------------------------------------
  // Entitlements: coercion, fallbacks, usage storage measurement, reservations
  // -------------------------------------------------------------------------

  const entitlementFake = fakeClient(({ text, params }) => {
    if (text.includes("get_entitlement")) {
      if (params[0] === W2) {
        throw pgError("42501", "Not authorized for this workspace")
      }
      if (params[1] === "stores.max") {
        return { rows: [{ granted: true, value: "3", source: "PLAN" }] }
      }
      if (params[1] === "analytics.basic") {
        return { rows: [{ granted: true, value: true, source: "GRANT" }] }
      }
      return { rows: [{ granted: false, value: null, source: "NONE" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const storeLimitEntitlement = await getEntitlementFromDb(
    entitlementFake.client,
    W1,
    "stores.max"
  )
  const boolEntitlement = await getEntitlementFromDb(
    entitlementFake.client,
    W1,
    "analytics.basic"
  )
  const deniedEntitlement = await getEntitlementFromDb(
    entitlementFake.client,
    W2,
    "stores.max"
  )
  check(
    "entitlement normalises stringified numbers/booleans and denies cross-tenant reads",
    storeLimitEntitlement.granted &&
      storeLimitEntitlement.value === 3 &&
      storeLimitEntitlement.source === "PLAN" &&
      boolEntitlement.value === true &&
      boolEntitlement.source === "GRANT" &&
      deniedEntitlement.granted === false &&
      deniedEntitlement.source === "NONE",
    { storeLimitEntitlement, boolEntitlement, deniedEntitlement }
  )
  check(
    "getLimit handles denied, numeric and unlimited entitlements",
    (await getLimitFromDb(entitlementFake.client, W1, "stores.max")) === 3 &&
      (await getLimitFromDb(entitlementFake.client, W1, "missing")) === 0 &&
      (await getLimitFromDb(entitlementFake.client, W2, "stores.max")) === 0
  )

  const canUseFake = fakeClient(({ text }) => {
    if (text.includes("can_use_feature")) {
      return { rows: [{ can_use_feature: true }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const canUseErrorFake = fakeClient(() => {
    throw pgError("42501", "denied")
  })
  check(
    "canUseFeature unwraps scalar boolean and fails closed on error",
    (await canUseFeatureFromDb(canUseFake.client, W1, "analytics.basic")) ===
      true &&
      (await canUseFeatureFromDb(canUseErrorFake.client, W2, "analytics.basic")) ===
        false
  )

  const usageFake = fakeClient(({ text, params }) => {
    if (text.includes("get_usage")) {
      return {
        rows: [
          {
            used: 2,
            reserved: 1,
            hard_limit: 25,
            remaining: 22,
            period_start: new Date("2026-12-01T00:00:00.000Z"),
            period_end: new Date("2027-01-01T00:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("workspace_storage_bytes")) {
      return {
        rows: [{ workspace_storage_bytes: params[0] === W1 ? "157286400" : "0" }],
      }
    }
    if (text.includes("get_entitlement")) {
      return {
        rows: [
          { granted: true, value: 5368709120, source: "PLAN" },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const usage = await getUsageFromDb(usageFake.client, W1, "orders.monthly")
  const storageUsage = await getUsageFromDb(usageFake.client, W1, "storage.bytes")
  const storageErrorFake = fakeClient(({ text }) => {
    if (text.includes("get_usage")) {
      return {
        rows: [
          {
            used: 0,
            reserved: 0,
            hard_limit: 100,
            remaining: 100,
            period_start: new Date("2026-12-01T00:00:00.000Z"),
            period_end: new Date("2027-01-01T00:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("workspace_storage_bytes")) {
      throw pgError("42501", "denied")
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const storageFallback = await getUsageFromDb(
    storageErrorFake.client,
    W1,
    "storage.bytes"
  )
  check(
    "usage maps timestamps/numbers and overrides storage.bytes with measured bytes and entitlement limit",
    usage?.used === 2 &&
      usage.reserved === 1 &&
      usage.hardLimit === 25 &&
      usage.periodStart === "2026-12-01T00:00:00.000Z" &&
      storageUsage?.used === 157286400 &&
      storageUsage.hardLimit === 5368709120 &&
      storageUsage.remaining === 5368709120 - 157286400 &&
      storageFallback !== null &&
      storageFallback.used === 0 &&
      storageFallback.hardLimit === 100,
    { usage, storageUsage, storageFallback }
  )

  const reserveFake = fakeClient(({ text }) => {
    if (text.includes("reserve_usage")) {
      return { rows: [{ reserve_usage: "res-1" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const reserveLimitedFake = fakeClient(() => {
    throw pgError("P0003", "Usage limit reached")
  })
  const reserveNotGrantedFake = fakeClient(() => {
    throw pgError("P0005", "Feature not granted")
  })
  const reserveErrorFake = fakeClient(() => {
    throw pgError("XX000", "boom")
  })
  const reserved = await reserveUsageFromDb(reserveFake.client, {
    workspaceId: W1,
    resourceKey: "orders.monthly",
    amount: 1,
    idempotencyKey: "k1",
  })
  const limited = await reserveUsageFromDb(reserveLimitedFake.client, {
    workspaceId: W1,
    resourceKey: "orders.monthly",
    amount: 1,
    idempotencyKey: "k2",
  })
  const notGranted = await reserveUsageFromDb(reserveNotGrantedFake.client, {
    workspaceId: W1,
    resourceKey: "orders.monthly",
    amount: 1,
    idempotencyKey: "k3",
  })
  const reserveError = await reserveUsageFromDb(reserveErrorFake.client, {
    workspaceId: W1,
    resourceKey: "orders.monthly",
    amount: 1,
    idempotencyKey: "k4",
  })
  check(
    "reserveUsage returns reservation id and maps P0003/P0005 to LIMIT_REACHED",
    reserved.kind === "RESERVED" &&
      reserved.reservationId === "res-1" &&
      limited.kind === "LIMIT_REACHED" &&
      notGranted.kind === "LIMIT_REACHED" &&
      reserveError.kind === "ERROR" &&
      reserveError.message === "boom",
    { reserved, limited, notGranted, reserveError }
  )

  const usageWriteFake = fakeClient(({ text }) => {
    if (text.includes("commit_usage") || text.includes("release_usage")) {
      return { rows: [{}] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const usageWriteErrorFake = fakeClient(() => {
    throw pgError("P0008", "already released")
  })
  check(
    "commit/release usage bind null resource ids and return false on errors",
    (await commitUsageFromDb(usageWriteFake.client, "res-1")) === true &&
      usageWriteFake.calls[0]?.params[1] === null &&
      (await releaseUsageFromDb(usageWriteFake.client, "res-1")) === true &&
      (await commitUsageFromDb(usageWriteErrorFake.client, "res-1")) === false &&
      (await releaseUsageFromDb(usageWriteErrorFake.client, "res-1")) === false
  )

  const sectionsFake = fakeClient(({ text, params }) => {
    if (text.includes("can_install_sections")) {
      if (Array.isArray(params[1]) && params[1][0] === "boom") {
        throw pgError("42501", "denied")
      }
      return {
        rows: [
          {
            registry_key: "hero/split@1",
            allowed: true,
            source: "PLAN",
            reason: null,
          },
          {
            registry_key: "hero/video@1",
            allowed: false,
            source: null,
            reason: "PURCHASE_REQUIRED",
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const sections = await checkSectionOwnershipFromDb(sectionsFake.client, W1, [
    "hero/split@1",
    "hero/video@1",
  ])
  const sectionsError = await silentErrors(() =>
    checkSectionOwnershipFromDb(sectionsFake.client, W1, ["boom"])
  )
  check(
    "section ownership maps decisions, binds key array, and fails open to an empty map on error",
    sections["hero/split@1"]?.allowed === true &&
      sections["hero/split@1"]?.source === "PLAN" &&
      sections["hero/video@1"]?.reason === "PURCHASE_REQUIRED" &&
      Object.keys(sectionsError).length === 0
  )

  // -------------------------------------------------------------------------
  // Plans: catalogue mapping + public query binding
  // -------------------------------------------------------------------------

  const plans: PlanCatalogueRow[] = [
    {
      id: "plan-free",
      key: "FREE",
      name: "Free",
      description: "Start",
      sort_order: 10,
    },
    {
      id: "plan-standard",
      key: "STANDARD",
      name: "Standard",
      description: "Grow",
      sort_order: 20,
    },
  ]
  const built = buildPublicPlans({
    plans,
    versions: [
      { id: "free-v1", plan_id: "plan-free", version: 1, lifecycle: "PUBLISHED" },
      {
        id: "standard-v1",
        plan_id: "plan-standard",
        version: 1,
        lifecycle: "PUBLISHED",
      },
      {
        id: "standard-v2",
        plan_id: "plan-standard",
        version: 2,
        lifecycle: "PUBLISHED",
      },
    ],
    prices: [
      {
        plan_version_id: "free-v1",
        currency: "BDT",
        interval: "MONTHLY",
        amount_minor: 0,
      },
      {
        plan_version_id: "standard-v1",
        currency: "BDT",
        interval: "MONTHLY",
        amount_minor: 1,
      },
      {
        plan_version_id: "standard-v2",
        currency: "BDT",
        interval: "MONTHLY",
        amount_minor: 290000,
      },
      {
        plan_version_id: "standard-v2",
        currency: "BDT",
        interval: "YEARLY",
        amount_minor: 2790000,
      },
    ],
    entitlements: [
      {
        plan_version_id: "standard-v2",
        feature_key: "stores.max",
        value: 3,
      },
      {
        plan_version_id: "standard-v2",
        feature_key: "orders.monthly",
        value: 1000,
      },
      {
        plan_version_id: "standard-v2",
        feature_key: "analytics.basic",
        value: true,
      },
      {
        plan_version_id: "standard-v2",
        feature_key: "sections.plan_included",
        value: 2,
      },
    ],
    features: [
      {
        key: "stores.max",
        name: "Stores",
        unit: "stores",
        is_metered: true,
        value_type: "INTEGER",
      },
      {
        key: "orders.monthly",
        name: "Monthly orders",
        unit: "orders",
        is_metered: true,
        value_type: "INTEGER",
      },
      {
        key: "sections.plan_included",
        name: "Plan-included sections",
        unit: "sections",
        is_metered: true,
        value_type: "INTEGER",
      },
      {
        key: "analytics.basic",
        name: "Basic analytics",
        unit: null,
        is_metered: false,
        value_type: "BOOLEAN",
      },
    ],
  })

  const standard = built.find((plan) => plan.key === "STANDARD")
  const free = built.find((plan) => plan.key === "FREE")

  check(
    "public plans pick newest version, BDT prices, ordered highlights, and pricing-copy flags",
    built.length === 2 &&
      standard?.currency === "BDT" &&
      standard.monthlyMinor === 290000 &&
      standard.yearlyMinor === 2790000 &&
      standard.highlighted === true &&
      standard.highlights.join("|") ===
        "3 stores|1,000 orders|Basic analytics|Remove Bikry branding" &&
      free?.monthlyMinor === 0 &&
      free.yearlyMinor === null &&
      free.highlighted === false,
    built
  )

  check(
    "public plans return empty when there are no published plans",
    buildPublicPlans({
      plans: [],
      versions: [],
      prices: [],
      entitlements: [],
      features: [],
    }).length === 0
  )

  const catalogueFake = fakeClient(({ text }) => {
    if (text.includes("from public.plans")) {
      return {
        rows: [
          {
            id: "plan-standard",
            key: "STANDARD",
            name: "Standard",
            description: "Grow",
            sort_order: 20,
          },
        ],
      }
    }
    if (text.includes("from public.plan_versions")) {
      return {
        rows: [
          {
            id: "standard-v2",
            plan_id: "plan-standard",
            version: 2,
            lifecycle: "PUBLISHED",
          },
        ],
      }
    }
    if (text.includes("from public.plan_prices")) {
      return { rows: [] }
    }
    if (text.includes("from public.plan_entitlements")) {
      return { rows: [] }
    }
    if (text.includes("from public.feature_definitions")) {
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  await queryPublishedPlans(catalogueFake.client)
  await queryPublishedVersions(catalogueFake.client, ["plan-standard"])
  await queryActivePrices(catalogueFake.client, ["standard-v2"])
  await queryPlanEntitlements(catalogueFake.client, ["standard-v2"])
  await queryFeatureDefinitions(catalogueFake.client)

  const versionsCall = catalogueFake.calls.find((call) =>
    call.text.includes("from public.plan_versions")
  )
  const pricesCall = catalogueFake.calls.find((call) =>
    call.text.includes("from public.plan_prices")
  )
  const featuresCall = catalogueFake.calls.find((call) =>
    call.text.includes("from public.feature_definitions")
  )
  check(
    "public catalogue queries bind status/active filters and array ids, never interpolate ids",
    versionsCall?.params[0] instanceof Array &&
      versionsCall?.text.includes("plan_id = any($1::uuid[])") &&
      versionsCall?.text.includes("lifecycle = 'PUBLISHED'") &&
      pricesCall?.params[0] instanceof Array &&
      pricesCall?.text.includes("active = true") &&
      featuresCall?.text.includes("order by is_metered desc, key asc") === true,
    { versionsCall, pricesCall, featuresCall }
  )

  // -------------------------------------------------------------------------
  // Storefront order lookup + non-BDT rejection
  // -------------------------------------------------------------------------

  const storefrontFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.orders") && text.includes("store_id = $1")) {
      if (params[0] !== S1 || params[1] !== "ord_1") {
        return { rows: [] }
      }
      return {
        rows: [
          {
            id: O1,
            public_id: "ord_1",
            status: "PAID",
            currency: "BDT",
            total_minor: 9500,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.order_items")) {
      return {
        rows: [
          {
            title: "Shirt",
            variant_label: null,
            quantity: 1,
            line_total_minor: 9500,
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const storefrontOrder = await getStorefrontOrderFromDb(
    storefrontFake.client,
    S1,
    "ord_1"
  )
  const wrongStoreOrder = await getStorefrontOrderFromDb(
    storefrontFake.client,
    "other-store",
    "ord_1"
  )
  check(
    "storefront order is store-scoped, maps items, and fails across stores",
    storefrontOrder?.public_id === "ord_1" &&
      storefrontOrder.created_at === "2026-12-24T10:00:00.000Z" &&
      storefrontOrder.order_items.length === 1 &&
      wrongStoreOrder === null,
    { storefrontOrder, wrongStoreOrder }
  )

  const bdtBilling = paymentCurrencyError("BDT", "billing")
  const bdtCheckout = paymentCurrencyError("BDT", "checkout")
  const usdBilling = paymentCurrencyError("USD", "billing")
  const usdCheckout = paymentCurrencyError("USD", "checkout")

  check(
    "non-BDT is rejected by both billing and checkout currency guards",
    bdtBilling === null &&
      bdtCheckout === null &&
      usdBilling !== null &&
      usdBilling.includes("USD") &&
      usdBilling.includes("BDT") &&
      usdCheckout !== null &&
      usdCheckout.includes("USD") &&
      usdCheckout.includes("BDT"),
    { usdBilling, usdCheckout }
  )

  finish("commerce-billing")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
