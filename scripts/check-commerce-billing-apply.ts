/**
 * Phase C2 commerce/billing money paths against an in-memory PGlite.
 *
 * PGlite is WASM PostgreSQL 19, not Neon. This script proves the real SQL used
 * by the migrated repositories applies and behaves correctly under a non-owner
 * runtime role with GUC-keyed RLS:
 * - public plan catalogue reads and BDT placeholder prices
 * - entitlement/usage RPCs, including cross-tenant denial
 * - checkout rate limit, order/attempt creation, verified payment apply,
 *   replay idempotency, amount mismatch rejection
 * - fulfilment, refund request/settle state transitions
 * - plan change -> invoice OPEN -> PAID, trial -> active, scheduled downgrade
 * - tenant isolation on direct order/customer reads
 *
 *   pnpm check:commerce:apply
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import { databaseError } from "../lib/db/errors.ts"
import type { QueryClient } from "../lib/db/query.ts"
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
} from "../lib/commerce/repository.ts"
import {
  consumeCheckoutAttemptFromDb,
  createCheckoutOrderFromDb,
  createPaymentAttemptFromDb,
  markPaymentAttemptPendingFromDb,
  processOrderPaymentResult,
} from "../lib/commerce/payments.ts"
import {
  changeWorkspacePlanFromDb,
  createPlatformPaymentAttemptFromDb,
  getBillingSummaryFromDb,
  getSubscriptionAccessBlockedFromDb,
  getSubscriptionPlanStateFromDb,
  listWorkspaceInvoicesFromDb,
  markPlatformPaymentAttemptPendingFromDb,
  processPlatformPaymentResult,
} from "../lib/billing/repository.ts"
import {
  canUseFeatureFromDb,
  getEntitlementFromDb,
  getUsageFromDb,
  reserveUsageFromDb,
  commitUsageFromDb,
} from "../lib/entitlements/repository.ts"
import { listPublicPlansFromClient } from "../lib/plans/catalogue.ts"
import { paymentCurrencyError } from "../lib/payments/currency.ts"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

let failures = 0

function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`ok    ${label}`)
  } else {
    failures += 1
    console.error(
      `FAIL  ${label}${detail === undefined ? "" : ` - ${JSON.stringify(detail)}`}`
    )
  }
}

const U1 = "11111111-1111-4111-8111-111111111111"
const U2 = "22222222-2222-4222-8222-222222222222"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const M1 = "c1111111-1111-4111-8111-111111111111"
const M2 = "c2222222-2222-4222-8222-222222222222"
const S1 = "d1111111-1111-4111-8111-111111111111"
const S2 = "d2222222-2222-4222-8222-222222222222"
const P1 = "e1111111-1111-4111-8111-111111111111"
const P2 = "e2222222-2222-4222-8222-222222222222"

type Claims = {
  actor: "user" | "service" | "public"
  userId?: string
  workspaceId?: string
}

async function main(): Promise<void> {
  const db = new PGlite()
  await db.waitReady

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
    try {
      await db.exec("begin")
      await db.exec(sql)
      await db.exec("commit")
      console.log(`ok    applied ${file}`)
    } catch (error) {
      await db.exec("rollback").catch(() => {})
      check(
        `apply ${file}`,
        false,
        error instanceof Error ? error.message : String(error)
      )
      await db.close()
      process.exit(1)
    }
  }

  await db.exec("create role app_runtime nologin")
  await db.exec("grant usage on schema public to app_runtime")
  await db.exec(
    "grant select, insert, update, delete on all tables in schema public to app_runtime"
  )
  await db.exec("grant execute on all functions in schema public to app_runtime")

  const adapter: QueryClient = {
    async query(text, params) {
      const result = await db.query(text, params ?? [])
      return { rows: result.rows }
    },
  }

  const runtimeTransaction = async <T>(
    claims: Claims,
    run: (client: QueryClient) => Promise<T>
  ): Promise<T> => {
    await db.exec("set role app_runtime")
    try {
      await db.exec("begin")
      try {
        await db.query("select set_config($1, $2, true)", [
          "app.actor",
          claims.actor,
        ])
        if (claims.userId !== undefined) {
          await db.query("select set_config($1, $2, true)", [
            "app.user_id",
            claims.userId,
          ])
        }
        if (claims.workspaceId !== undefined) {
          await db.query("select set_config($1, $2, true)", [
            "app.workspace_id",
            claims.workspaceId,
          ])
        }
        const result = await run(adapter)
        await db.exec("commit")
        return result
      } catch (error) {
        await db.exec("rollback").catch(() => {})
        throw error
      }
    } finally {
      await db.exec("reset role")
    }
  }

  const scalar = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    const row = result.rows[0] as Record<string, unknown>
    return row[Object.keys(row)[0]] as T
  }

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    return result.rows[0]
  }

  const expectCode = async (
    run: () => Promise<unknown>,
    expected: string
  ): Promise<{ ok: boolean; error?: unknown }> => {
    try {
      await run()
      return { ok: false }
    } catch (error) {
      const info = databaseError(error)
      return { ok: info.code === expected, error: info }
    }
  }

  // --- fixtures ------------------------------------------------------------
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.auth_users (id, email, password_hash) values ($1, $2, 'hash'), ($3, $4, 'hash')`,
      [U1, "one@example.bd", U2, "two@example.bd"]
    )
    await client.query(
      `insert into public.profiles (id, email) values ($1, $2), ($3, $4)`,
      [U1, "one@example.bd", U2, "two@example.bd"]
    )
    await client.query(
      `insert into public.workspaces (id, name, slug, created_by) values ($1, 'One', 'one', $2), ($3, 'Two', 'two', $4)`,
      [W1, U1, W2, U2]
    )
    await client.query(
      `insert into public.workspace_memberships (id, workspace_id, user_id, role) values ($1, $2, $3, 'OWNER'), ($4, $5, $6, 'OWNER')`,
      [M1, W1, U1, M2, W2, U2]
    )
    await client.query(
      `insert into public.stores (id, workspace_id, name, subdomain, status, currency, created_by) values ($1, $2, 'Store One', 'storeone', 'PUBLISHED', 'BDT', $3), ($4, $5, 'Store Two', 'storetwo', 'PUBLISHED', 'BDT', $6)`,
      [S1, W1, U1, S2, W2, U2]
    )
    await client.query(
      `insert into public.products (id, workspace_id, store_id, title, price_minor, currency, availability) values ($1, $2, $3, 'Shirt', 9500, 'BDT', 'AVAILABLE'), ($4, $5, $6, 'Mug', 4500, 'BDT', 'AVAILABLE')`,
      [P1, W1, S1, P2, W2, S2]
    )
    await client.query(`select public.initialize_workspace_entitlements($1, 'FREE')`, [W1])
    await client.query(`select public.initialize_workspace_entitlements($1, 'FREE')`, [W2])
  })

  // --- public plans --------------------------------------------------------
  const plans = await runtimeTransaction({ actor: "public" }, (client) =>
    listPublicPlansFromClient(client)
  )
  const standard = plans.find((plan) => plan.key === "STANDARD")
  const premium = plans.find((plan) => plan.key === "PREMIUM")
  check(
    "public catalogue reads three published BDT plans (Standard 2,900, Premium 9,900)",
    plans.length === 3 &&
      plans.every((plan) => plan.currency === "BDT") &&
      standard?.monthlyMinor === 290000 &&
      standard.yearlyMinor === 2790000 &&
      standard.highlighted === true &&
      premium?.monthlyMinor === 990000 &&
      premium.yearlyMinor === 7590000,
    plans
  )

  check(
    "non-BDT currency guard still refuses USD for checkout and billing",
    paymentCurrencyError("BDT", "checkout") === null &&
      paymentCurrencyError("USD", "checkout")?.includes("BDT") === true &&
      paymentCurrencyError("USD", "billing")?.includes("BDT") === true
  )

  // --- entitlements + usage ------------------------------------------------
  const entitlement = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getEntitlementFromDb(client, W1, "stores.max")
  )
  const crossEntitlement = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getEntitlementFromDb(client, W2, "stores.max")
  )
  const crossCanUse = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => canUseFeatureFromDb(client, W2, "analytics.basic")
  )
  check(
    "entitlement RPC returns the plan grant and denies a cross-tenant workspace",
    entitlement.granted === true &&
      entitlement.source === "PLAN" &&
      typeof entitlement.value === "number" &&
      crossEntitlement.granted === false &&
      crossEntitlement.source === "NONE" &&
      crossCanUse === false,
    { entitlement, crossEntitlement, crossCanUse }
  )

  const reserved = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      reserveUsageFromDb(client, {
        workspaceId: W1,
        resourceKey: "orders.monthly",
        amount: 1,
        idempotencyKey: "usage-idem-1",
      })
  )
  const reservedReplay = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      reserveUsageFromDb(client, {
        workspaceId: W1,
        resourceKey: "orders.monthly",
        amount: 1,
        idempotencyKey: "usage-idem-1",
      })
  )
  const committed = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      reserved.kind === "RESERVED"
        ? commitUsageFromDb(client, reserved.reservationId)
        : Promise.resolve(false)
  )
  const usage = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getUsageFromDb(client, W1, "orders.monthly")
  )
  check(
    "reserve_usage is idempotent on its key, commits once, and get_usage reports the count",
    reserved.kind === "RESERVED" &&
      reservedReplay.kind === "RESERVED" &&
      reservedReplay.reservationId === reserved.reservationId &&
      committed === true &&
      usage !== null &&
      usage.used >= 1 &&
      typeof usage.periodStart === "string",
    { reserved, reservedReplay, committed, usage }
  )

  // --- checkout rate limit + order/payment lifecycle -----------------------
  const throttle1 = await runtimeTransaction({ actor: "service" }, (client) =>
    consumeCheckoutAttemptFromDb(client, "checkout:limit-key", 2, 60)
  )
  const throttle2 = await runtimeTransaction({ actor: "service" }, (client) =>
    consumeCheckoutAttemptFromDb(client, "checkout:limit-key", 2, 60)
  )
  const throttle3 = await runtimeTransaction({ actor: "service" }, (client) =>
    consumeCheckoutAttemptFromDb(client, "checkout:limit-key", 2, 60)
  )
  check(
    "consume_auth_attempt enforces the checkout rate limit",
    throttle1 === true && throttle2 === true && throttle3 === false,
    { throttle1, throttle2, throttle3 }
  )

  const order1 = await runtimeTransaction(
    { actor: "service", workspaceId: W1 },
    (client) =>
      createCheckoutOrderFromDb(client, {
        storeId: S1,
        quantity: 1,
        customerData: {
          name: "Alice",
          email: "alice@example.bd",
          phone: "+8801700000000",
          notes: "",
          consent: { marketing: true },
        },
        idempotencyKey: "order-idem-1",
      })
  )
  const order2 = await runtimeTransaction(
    { actor: "service", workspaceId: W2 },
    (client) =>
      createCheckoutOrderFromDb(client, {
        storeId: S2,
        quantity: 1,
        customerData: {
          name: "Bob",
          email: "bob@example.bd",
          phone: "+8801800000000",
          notes: "",
          consent: {},
        },
        idempotencyKey: "order-idem-2",
      })
  )
  check(
    "create_order derives the price server-side and creates pending orders per store",
    order1.total_minor === 9500 &&
      order1.currency === "BDT" &&
      order2.total_minor === 4500 &&
      order2.currency === "BDT",
    { order1, order2 }
  )

  const attempt1 = await runtimeTransaction(
    { actor: "service", workspaceId: W1 },
    (client) =>
      createPaymentAttemptFromDb(client, {
        orderId: order1.id,
        providerKey: "test_gateway",
        idempotencyKey: "order-idem-1:test_gateway",
        returnUrl: `https://shop.example.bd/order/${order1.public_id}`,
        cancelUrl: `https://shop.example.bd/order/${order1.public_id}`,
      })
  )
  await runtimeTransaction({ actor: "service", workspaceId: W1 }, (client) =>
    markPaymentAttemptPendingFromDb(
      client,
      attempt1.id,
      "test_ref_order1",
      { provider: "test_gateway", test: true }
    )
  )
  check(
    "payment attempt copies the order amount and moves CREATED -> PENDING",
    attempt1.status === "CREATED" &&
      attempt1.amount_minor === 9500 &&
      attempt1.currency === "BDT" &&
      (await scalar<string>(
        "select status::text from public.payment_attempts where id = $1",
        [attempt1.id]
      )) === "PENDING"
  )

  const paymentResult = {
    providerEventId: "evt-order1-bad",
    providerReference: "test_ref_order1",
    outcome: "SUCCEEDED" as const,
    providerTransactionId: "txn-bad",
    amountMinor: 9499,
    currency: "BDT",
    eventType: "test.payment.succeeded",
    payload: { source: "pglite" },
  }
  const mismatch = await runtimeTransaction(
    { actor: "service", workspaceId: W1 },
    (client) =>
      processOrderPaymentResult(client, {
        providerKey: "test_gateway",
        result: paymentResult,
        reportedFromAttempt: false,
      })
  )
  const afterMismatch = await one<{ status: string }>(
    "select status::text as status from public.orders where id = $1",
    [order1.id]
  )
  check(
    "amount mismatch is rejected, recorded, and leaves the order PENDING_PAYMENT",
    mismatch.kind === "processed" &&
      mismatch.outcome.applied === false &&
      mismatch.outcome.rejection_reason ===
        "Reported amount or currency did not match the attempt" &&
      afterMismatch.status === "PENDING_PAYMENT",
    { mismatch, afterMismatch }
  )

  const goodResult = {
    ...paymentResult,
    providerEventId: "evt-order1-ok",
    providerTransactionId: "txn-order1",
    amountMinor: 9500,
  }
  const paid = await runtimeTransaction(
    { actor: "service", workspaceId: W1 },
    (client) =>
      processOrderPaymentResult(client, {
        providerKey: "test_gateway",
        result: goodResult,
        reportedFromAttempt: false,
      })
  )
  const paidReplay = await runtimeTransaction(
    { actor: "service", workspaceId: W1 },
    (client) =>
      processOrderPaymentResult(client, {
        providerKey: "test_gateway",
        result: goodResult,
        reportedFromAttempt: false,
      })
  )
  const orderAfterPay = await one<{
    status: string
    paid_at: Date | null
  }>("select status::text as status, paid_at from public.orders where id = $1", [
    order1.id,
  ])
  const eventCount = await scalar<number>(
    `select count(*)::int from public.payment_events
     where provider_key = 'test_gateway' and provider_event_id = 'evt-order1-ok'`
  )
  const attemptAfterPay = await one<{
    status: string
    provider_transaction_id: string | null
  }>(
    "select status::text as status, provider_transaction_id from public.payment_attempts where id = $1",
    [attempt1.id]
  )
  check(
    "verified payment marks the order PAID and replays idempotently (single event row)",
    paid.kind === "processed" &&
      paid.outcome.applied === true &&
      paid.outcome.order_status === "PAID" &&
      paidReplay.kind === "processed" &&
      paidReplay.outcome.applied === false &&
      orderAfterPay.status === "PAID" &&
      orderAfterPay.paid_at !== null &&
      eventCount === 1 &&
      attemptAfterPay.status === "SUCCEEDED" &&
      attemptAfterPay.provider_transaction_id === "txn-order1",
    { paid, paidReplay, orderAfterPay, eventCount, attemptAfterPay }
  )

  // --- tenant isolation on direct reads + writes ---------------------------
  const user1Orders = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => listOrdersFromDb(client, W1)
  )
  const user1CrossOrders = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => listOrdersFromDb(client, W2)
  )
  const user1CrossDetail = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getOrderDetailFromDb(client, W2, order2.id)
  )
  const user2Orders = await runtimeTransaction(
    { actor: "user", userId: U2, workspaceId: W2 },
    (client) => listOrdersFromDb(client, W2)
  )
  const rowCountsUser1 = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    async (client) => {
      const orders = await client.query(
        "select count(*)::int as c from public.orders"
      )
      const customers = await client.query(
        "select count(*)::int as c from public.customers"
      )
      const stores = await client.query(
        "select count(*)::int as c from public.stores"
      )
      return {
        orders: Number((orders.rows[0] as { c: number }).c),
        customers: Number((customers.rows[0] as { c: number }).c),
        stores: Number((stores.rows[0] as { c: number }).c),
      }
    }
  )
  check(
    "user actor reads only their own workspace orders/customers/stores",
    user1Orders.total === 1 &&
      user1Orders.orders[0]?.id === order1.id &&
      user1CrossOrders.total === 0 &&
      user1CrossDetail === null &&
      user2Orders.total === 1 &&
      user2Orders.orders[0]?.id === order2.id &&
      rowCountsUser1.orders === 1 &&
      rowCountsUser1.customers === 1 &&
      rowCountsUser1.stores === 1,
    {
      user1Orders,
      user1CrossOrders,
      user1CrossDetail,
      user2Orders,
      rowCountsUser1,
    }
  )

  const detail = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getOrderDetailFromDb(client, W1, order1.id)
  )
  check(
    "order detail reads nested items/history/attempts/customer/store for its workspace",
    detail !== null &&
      detail.items.length === 1 &&
      detail.history.length >= 2 &&
      detail.attempts.length === 1 &&
      detail.customer?.email === "alice@example.bd" &&
      detail.store?.name === "Store One" &&
      typeOf(detail.order.created_at) === "string",
    detail
  )

  const summary1 = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getCommerceSummaryFromDb(client, W1)
  )
  const summaryCross = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getCommerceSummaryFromDb(client, W2)
  )
  check(
    "commerce summary counts its workspace and returns zeros on cross-tenant denial",
    summary1.ordersTotal === 1 &&
      summary1.ordersPaid === 1 &&
      summary1.customersTotal === 1 &&
      summary1.revenueByCurrency.BDT === 9500 &&
      summaryCross.ordersTotal === 0 &&
      summaryCross.customersTotal === 0,
    { summary1, summaryCross }
  )

  const customers1 = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => listCustomersFromDb(client, W1)
  )
  const customersCross = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => listCustomersFromDb(client, W2)
  )
  const customerId = detail?.customer?.id ?? ""
  const customerDetail = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getCustomerDetailFromDb(client, W1, customerId)
  )
  const customerCross = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getCustomerDetailFromDb(client, W2, customerId)
  )
  check(
    "customer list/detail are workspace-scoped and respect RLS",
    customers1.total === 1 &&
      customers1.customers[0]?.orderCount === 1 &&
      customersCross.total === 0 &&
      customerDetail?.customer.id === customerId &&
      customerDetail.orders.length === 1 &&
      customerCross === null,
    { customers1, customersCross, customerDetail, customerCross }
  )

  const notesOk = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => updateCustomerNotesFromDb(client, W1, customerId, "VIP")
  )
  const notesCross = await runtimeTransaction(
    { actor: "user", userId: U2, workspaceId: W2 },
    (client) => updateCustomerNotesFromDb(client, W2, customerId, "Hijack")
  )
  const notesAfter = await scalar<string | null>(
    "select notes from public.customers where id = $1",
    [customerId]
  )
  check(
    "customer notes update succeeds for its workspace and is denied cross-tenant",
    notesOk.ok === true &&
      notesCross.ok === false &&
      notesCross.reason === "not_found" &&
      notesAfter === "VIP",
    { notesOk, notesCross, notesAfter }
  )

  const withheld = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => isOrderWithheldFromDb(client, order1.id)
  )
  check("is_order_withheld reads the scalar RPC for a normal order", withheld === false)

  const storefrontOrder = await runtimeTransaction(
    { actor: "service" },
    (client) => getStorefrontOrderFromDb(client, S1, order1.public_id)
  )
  const storefrontWrongStore = await runtimeTransaction(
    { actor: "service" },
    (client) => getStorefrontOrderFromDb(client, S2, order1.public_id)
  )
  check(
    "storefront order lookup is scoped to the resolved store",
    storefrontOrder?.public_id === order1.public_id &&
      storefrontOrder.order_items.length === 1 &&
      storefrontWrongStore === null,
    { storefrontOrder, storefrontWrongStore }
  )

  // --- fulfilment + refund transitions -------------------------------------
  const fulfilled = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      updateOrderFulfillmentFromDb(
        client,
        W1,
        order1.id,
        "PROCESSING",
        "packing"
      )
  )
  const crossFulfilled = await runtimeTransaction(
    { actor: "user", userId: U2, workspaceId: W2 },
    (client) =>
      updateOrderFulfillmentFromDb(
        client,
        W2,
        order1.id,
        "PROCESSING",
        "hijack"
      )
  )
  const statusAfterFulfill = await scalar<string>(
    "select status::text from public.orders where id = $1",
    [order1.id]
  )
  check(
    "fulfilment moves PAID -> PROCESSING and denies another workspace",
    fulfilled.ok === true &&
      crossFulfilled.ok === false &&
      crossFulfilled.code === "42501" &&
      statusAfterFulfill === "PROCESSING",
    { fulfilled, crossFulfilled, statusAfterFulfill }
  )

  const refundRequested = await runtimeTransaction(
    { actor: "service", userId: U1, workspaceId: W1 },
    (client) =>
      requestOrderRefundFromDb(client, W1, order1.id, "damaged", U1)
  )
  const refundCross = await runtimeTransaction(
    { actor: "service", userId: U2, workspaceId: W2 },
    (client) =>
      requestOrderRefundFromDb(client, W2, order1.id, "hijack", U2)
  )
  const statusAfterRefundRequest = await scalar<string>(
    "select status::text from public.orders where id = $1",
    [order1.id]
  )
  check(
    "refund request records PENDING refund, moves order to REFUND_PENDING, and denies cross-workspace",
    refundRequested.ok === true &&
      refundRequested.refund.status === "PENDING" &&
      refundRequested.refund.amount_minor === 9500 &&
      refundCross.ok === false &&
      refundCross.code === "42501" &&
      statusAfterRefundRequest === "REFUND_PENDING",
    { refundRequested, refundCross, statusAfterRefundRequest }
  )

  if (refundRequested.ok) {
    await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        settleOrderRefundFromDb(client, refundRequested.refund.id, {
          outcome: "REFUNDED",
          reportedRefundId: "provider_refund_1",
        })
    )
    await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        settleOrderRefundFromDb(client, refundRequested.refund.id, {
          outcome: "REFUNDED",
          reportedRefundId: "provider_refund_1",
        })
    )
  }
  const statusAfterRefund = await scalar<string>(
    "select status::text from public.orders where id = $1",
    [order1.id]
  )
  const refundRow = await one<{ status: string; provider_refund_id: string | null }>(
    "select status::text as status, provider_refund_id from public.order_refunds where order_id = $1",
    [order1.id]
  )
  check(
    "settle_order_refund moves REFUND_PENDING -> REFUNDED and is idempotent on replay",
    statusAfterRefund === "REFUNDED" &&
      refundRow.status === "REFUNDED" &&
      refundRow.provider_refund_id === "provider_refund_1",
    { statusAfterRefund, refundRow }
  )

  // --- billing plan change -> invoice -> platform payment ------------------
  const planChange = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      changeWorkspacePlanFromDb(client, W1, "STANDARD", "MONTHLY")
  )
  check(
    "change_workspace_plan upgrades FREE -> STANDARD (trial) and opens a 2,900 BDT invoice",
    planChange?.outcome === "APPLIED" &&
      planChange.status === "TRIALING" &&
      planChange.amountMinor === 290000 &&
      planChange.effectiveAt !== null &&
      typeof planChange.effectiveAt === "string",
    planChange
  )

  const invoiceId = await scalar<string>(
    `select id::text from public.subscription_invoices
     where workspace_id = $1 and status = 'OPEN'
     order by period_start desc limit 1`,
    [W1]
  )
  const billingSummary = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getBillingSummaryFromDb(client, W1)
  )
  const invoices = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => listWorkspaceInvoicesFromDb(client, W1)
  )
  const planState = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getSubscriptionPlanStateFromDb(client, W1)
  )
  const blockedBefore = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getSubscriptionAccessBlockedFromDb(client, W1)
  )
  check(
    "billing page reads show the open invoice, STANDARD plan, and TIMESTAMPS as ISO strings",
    billingSummary?.status === "TRIALING" &&
      billingSummary.billing_interval === "MONTHLY" &&
      billingSummary.plan_name === "Standard" &&
      billingSummary.next_invoice_id === invoiceId &&
      billingSummary.next_amount_minor === 290000 &&
      billingSummary.next_currency === "BDT" &&
      typeof billingSummary.current_period_end === "string" &&
      invoices.length === 1 &&
      invoices[0]?.id === invoiceId &&
      invoices[0]?.status === "OPEN" &&
      typeof invoices[0]?.period_start === "string" &&
      planState.currentPlanKey === "STANDARD" &&
      planState.scheduledAt === null &&
      blockedBefore === false,
    { billingSummary, invoices, planState, blockedBefore }
  )

  const crossPlanChange = await expectCode(
    () =>
      runtimeTransaction(
        { actor: "user", userId: U2, workspaceId: W2 },
        (client) => changeWorkspacePlanFromDb(client, W1, "PREMIUM", "MONTHLY")
      ),
    "42501"
  )
  const crossBillingRead = await expectCode(
    () =>
      runtimeTransaction(
        { actor: "user", userId: U2, workspaceId: W2 },
        (client) => getBillingSummaryFromDb(client, W1)
      ),
    "42501"
  )
  check(
    "billing plan change and summary deny another workspace's member",
    crossPlanChange.ok === true && crossBillingRead.ok === true,
    { crossPlanChange, crossBillingRead }
  )

  const platformAttempt = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      createPlatformPaymentAttemptFromDb(client, {
        invoiceId,
        providerKey: "test_gateway",
        idempotencyKey: "billing:invoice:1",
        returnUrl: "https://app.example.bd/billing/one?payment=return",
        cancelUrl: "https://app.example.bd/billing/one?payment=cancelled",
      })
  )
  await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      markPlatformPaymentAttemptPendingFromDb(
        client,
        platformAttempt.id,
        "plat_ref_1",
        {}
      )
  )
  const platformCross = await expectCode(
    () =>
      runtimeTransaction(
        { actor: "user", userId: U2, workspaceId: W2 },
        (client) =>
          createPlatformPaymentAttemptFromDb(client, {
            invoiceId,
            providerKey: "test_gateway",
            idempotencyKey: "billing:invoice:cross",
            returnUrl: "https://app.example.bd/billing/one",
            cancelUrl: "https://app.example.bd/billing/one",
          })
      ),
    "42501"
  )
  check(
    "platform payment attempt copies invoice total (2,900 BDT), moves to PENDING, and denies cross-tenant",
    platformAttempt.amount_minor === 290000 &&
      platformAttempt.currency === "BDT" &&
      (await scalar<string>(
        "select status::text from public.platform_payment_attempts where id = $1",
        [platformAttempt.id]
      )) === "PENDING" &&
      platformCross.ok === true,
    { platformAttempt, platformCross }
  )

  const platformMismatch = await runtimeTransaction(
    { actor: "service" },
    (client) =>
      processPlatformPaymentResult(client, {
        providerKey: "test_gateway",
        result: {
          providerEventId: "pe-bad",
          providerReference: "plat_ref_1",
          outcome: "SUCCEEDED",
          providerTransactionId: "ptxn-bad",
          amountMinor: 289999,
          currency: "BDT",
          eventType: "test.payment.succeeded",
          payload: {},
        },
      })
  )
  const invoiceAfterMismatch = await scalar<string>(
    "select status::text from public.subscription_invoices where id = $1",
    [invoiceId]
  )
  check(
    "platform amount mismatch is rejected and the invoice remains OPEN",
    platformMismatch.kind === "processed" &&
      platformMismatch.outcome.applied === false &&
      platformMismatch.outcome.rejection_reason ===
        "The reported amount does not match the invoice" &&
      invoiceAfterMismatch === "OPEN",
    { platformMismatch, invoiceAfterMismatch }
  )

  const platformAttempt2 = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      createPlatformPaymentAttemptFromDb(client, {
        invoiceId,
        providerKey: "test_gateway",
        idempotencyKey: "billing:invoice:2",
        returnUrl: "https://app.example.bd/billing/one?payment=return",
        cancelUrl: "https://app.example.bd/billing/one?payment=cancelled",
      })
  )
  await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) =>
      markPlatformPaymentAttemptPendingFromDb(
        client,
        platformAttempt2.id,
        "plat_ref_2",
        {}
      )
  )

  const platformResult = {
    providerEventId: "pe-ok",
    providerReference: "plat_ref_2",
    outcome: "SUCCEEDED" as const,
    providerTransactionId: "ptxn-ok",
    amountMinor: 290000,
    currency: "BDT",
    eventType: "test.payment.succeeded",
    payload: {},
  }
  const platformPaid = await runtimeTransaction(
    { actor: "service" },
    (client) =>
      processPlatformPaymentResult(client, {
        providerKey: "test_gateway",
        result: platformResult,
      })
  )
  const platformReplay = await runtimeTransaction(
    { actor: "service" },
    (client) =>
      processPlatformPaymentResult(client, {
        providerKey: "test_gateway",
        result: platformResult,
      })
  )
  const platformUnknown = await runtimeTransaction(
    { actor: "service" },
    (client) =>
      processPlatformPaymentResult(client, {
        providerKey: "test_gateway",
        result: { ...platformResult, providerReference: "missing" },
      })
  )
  const invoiceAfterPay = await one<{
    status: string
    paid_at: Date | null
    paid_reference: string | null
  }>(
    "select status::text as status, paid_at, paid_reference from public.subscription_invoices where id = $1",
    [invoiceId]
  )
  const subscriptionAfterPay = await one<{ status: string }>(
    "select status::text as status from public.subscriptions where workspace_id = $1",
    [W1]
  )
  const platformEventCount = await scalar<number>(
    `select count(*)::int from public.platform_payment_events
     where provider_key = 'test_gateway' and provider_event_id = 'pe-ok'`
  )
  check(
    "platform payment settles OPEN -> PAID, activates the subscription, and replay is idempotent",
    platformPaid.kind === "processed" &&
      platformPaid.outcome.applied === true &&
      platformPaid.outcome.subscription_status === "ACTIVE" &&
      platformReplay.kind === "processed" &&
      platformReplay.outcome.applied === false &&
      platformReplay.outcome.rejection_reason ===
        "This event was already applied" &&
      platformUnknown.kind === "unknown_reference" &&
      invoiceAfterPay.status === "PAID" &&
      invoiceAfterPay.paid_at !== null &&
      invoiceAfterPay.paid_reference === "plat_ref_2" &&
      subscriptionAfterPay.status === "ACTIVE" &&
      platformEventCount === 1,
    {
      platformPaid,
      platformReplay,
      platformUnknown,
      invoiceAfterPay,
      subscriptionAfterPay,
      platformEventCount,
    }
  )

  const summaryAfterPay = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => getBillingSummaryFromDb(client, W1)
  )
  check(
    "billing summary after payment reports ACTIVE with no open invoice",
    summaryAfterPay?.status === "ACTIVE" &&
      summaryAfterPay.next_invoice_id === null &&
      summaryAfterPay.next_amount_minor === null,
    summaryAfterPay
  )

  const downgrade = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    (client) => changeWorkspacePlanFromDb(client, W1, "FREE", "MONTHLY")
  )
  check(
    "downgrade on a paid plan is scheduled for the period end",
    downgrade?.outcome === "SCHEDULED" &&
      downgrade.effectiveAt !== null &&
      downgrade.amountMinor === null,
    downgrade
  )

  await db.close()

  if (failures > 0) {
    console.error(`\n${failures} commerce/billing apply check(s) failed.`)
    process.exit(1)
  }
  console.log(
    "\ncheck:commerce:apply passed (PGlite - WASM PostgreSQL, not Neon)."
  )
}

function typeOf(value: unknown): string {
  return typeof value
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
