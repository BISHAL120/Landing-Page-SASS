/**
 * Commerce tests: order creation, the payment state machine, and the tenant
 * boundary around both.
 *
 * The cases that matter here are the ones where a mistake costs real money:
 * a client influencing a price, a payment being applied twice, a callback
 * reporting the wrong amount, a failed checkout consuming the monthly
 * allowance, or one workspace reading another's orders.
 *
 *   pnpm legacy:commerce
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "commerce-test-password-1234"
const PROVIDER = "test_gateway"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
  productId: string
  email: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `commerce-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Tester` },
  })

  if (error || !created.user) {
    throw new Error(`could not create ${name}: ${error?.message}`)
  }

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in ${name}: ${signInError.message}`)
  }

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    {
      workspace_name: `${name} Workspace`,
      workspace_slug: `${name}-commerce-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const { data: store, error: storeError } = await client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: `${name}-commerce-${RUN_ID}`,
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  // A published store with an available product is the precondition for any
  // order at all. The dashboard reaches this state through the page builder;
  // here it is set directly so these tests are about commerce and not about
  // publishing.
  const { error: publishError } = await admin
    .from("stores")
    .update({ status: "PUBLISHED" })
    .eq("id", store.id)

  if (publishError) {
    throw new Error(`could not publish store: ${publishError.message}`)
  }

  const { data: product, error: productError } = await admin
    .from("products")
    .insert({
      workspace_id: workspace.id,
      store_id: store.id,
      title: `${name} Product`,
      price_minor: 2500,
      currency: "USD",
      availability: "AVAILABLE",
    })
    .select("id")
    .single()

  if (productError || !product) {
    throw new Error(`could not create product: ${productError?.message}`)
  }

  return {
    userId: created.user.id,
    client,
    workspaceId: workspace.id,
    storeId: store.id,
    productId: product.id,
    email,
  }
}

/** Creates an order through the checkout function, as the route would. */
async function createOrder(
  fixture: Fixture,
  options: {
    quantity?: number
    idempotencyKey: string
    email?: string
    variantId?: string | null
    storeId?: string
  }
) {
  return admin.rpc("create_order", {
    target_store_id: options.storeId ?? fixture.storeId,
    order_quantity: options.quantity ?? 1,
    customer_data: {
      email: options.email ?? `shopper-${RUN_ID}@example.com`,
      name: "Test Shopper",
      phone: "+15550000000",
      notes: "Leave at the door",
      consent: { marketing: false },
    },
    target_variant_id: options.variantId ?? null,
    idempotency_key: options.idempotencyKey,
  })
}

async function usage(fixture: Fixture, resourceKey: string) {
  const { data } = await admin.rpc("get_usage", {
    target_workspace_id: fixture.workspaceId,
    target_resource_key: resourceKey,
  })

  return data?.[0]
}

async function main() {
  console.log(`Commerce test (${config.target})\n`)

  let owner: Fixture | undefined
  let outsider: Fixture | undefined
  let staffUserId: string | undefined
  // A dedicated account for the abandoned-order block: a Free account may own
  // only one workspace, so a test that needs its own workspace needs a user.
  let abandonOwner: Fixture | undefined

  try {
    owner = await createFixture("owner")
    outsider = await createFixture("outsider")
    abandonOwner = await createFixture("abandon")

    const workspaceId = owner.workspaceId

    // -----------------------------------------------------------------------
    // Order creation
    // -----------------------------------------------------------------------

    const { data: order, error: orderError } = await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-1`,
    })

    check("a shopper can create an order", !orderError && !!order, {
      error: orderError?.message,
    })

    check(
      "the order starts awaiting payment",
      order?.status === "PENDING_PAYMENT",
      order?.status
    )

    check(
      "the total is the product price, taken from the database",
      order?.total_minor === 2500 && order?.currency === "USD",
      { total: order?.total_minor, currency: order?.currency }
    )

    check(
      "the order has an opaque public identifier",
      typeof order?.public_id === "string" &&
        order.public_id.startsWith("ord_") &&
        order.public_id !== order.id,
      order?.public_id
    )

    const { data: items } = await admin
      .from("order_items")
      .select("title, quantity, unit_price_minor, line_total_minor, currency")
      .eq("order_id", order?.id ?? "")

    check(
      "the line item snapshots the product",
      items?.length === 1 &&
        items[0].title === "owner Product" &&
        items[0].quantity === 1 &&
        items[0].unit_price_minor === 2500 &&
        items[0].line_total_minor === 2500,
      items
    )

    const { data: history } = await admin
      .from("order_status_history")
      .select("from_status, to_status, reason")
      .eq("order_id", order?.id ?? "")

    check(
      "the history opens with a system transition",
      history?.length === 1 &&
        history[0].from_status === null &&
        history[0].to_status === "PENDING_PAYMENT",
      history
    )

    // -----------------------------------------------------------------------
    // The monthly limit is held, not consumed
    // -----------------------------------------------------------------------

    const heldUsage = await usage(owner, "orders.monthly")

    check(
      "an unpaid order holds a slot rather than consuming it",
      heldUsage?.used === 0 && heldUsage?.reserved === 1,
      heldUsage
    )

    // -----------------------------------------------------------------------
    // The customer is created and reused
    // -----------------------------------------------------------------------

    const { data: customers } = await admin
      .from("customers")
      .select("id, email, email_normalized, name")
      .eq("workspace_id", workspaceId)

    check(
      "checkout creates the workspace's customer record",
      customers?.length === 1 &&
        customers[0].email_normalized === `shopper-${RUN_ID}@example.com`,
      customers
    )

    const shopperEmail = `shopper-${RUN_ID}@example.com`

    const { data: sameShopper } = await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-2`,
      email: shopperEmail,
    })

    const { data: afterSecond } = await admin
      .from("customers")
      .select("id")
      .eq("workspace_id", workspaceId)

    check(
      "a repeat shopper reuses the same customer record",
      sameShopper?.customer_id === order?.customer_id &&
        afterSecond?.length === 1,
      { count: afterSecond?.length, same: sameShopper?.customer_id === order?.customer_id }
    )

    // -----------------------------------------------------------------------
    // Idempotency
    // -----------------------------------------------------------------------

    const beforeReplay = await usage(owner, "orders.monthly")

    const replay = await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-1`,
    })

    check(
      "replaying an idempotency key returns the original order",
      replay.data?.id === order?.id,
      { first: order?.id, replay: replay.data?.id }
    )

    const afterReplay = await usage(owner, "orders.monthly")

    check(
      "a replay does not hold a second slot",
      afterReplay?.reserved === beforeReplay?.reserved,
      { before: beforeReplay?.reserved, after: afterReplay?.reserved }
    )

    const concurrent = await Promise.all(
      [1, 2].map(() =>
        createOrder(owner!, { idempotencyKey: `order-${RUN_ID}-race` })
      )
    )

    const concurrentIds = new Set(
      concurrent.map((result) => result.data?.id).filter(Boolean)
    )

    check(
      "concurrent requests with one key produce one order",
      concurrentIds.size === 1,
      {
        ids: [...concurrentIds],
        errors: concurrent.map((r) => r.error?.code),
      }
    )

    // -----------------------------------------------------------------------
    // Refusals
    // -----------------------------------------------------------------------

    // An unpublished store must not take orders, or a merchant could keep
    // selling from a page they took down.
    await admin
      .from("stores")
      .update({ status: "DRAFT" })
      .eq("id", outsider!.storeId)

    const { error: unpublishedError } = await createOrder(outsider, {
      idempotencyKey: `order-${RUN_ID}-draft`,
    })

    check(
      "an unpublished store refuses orders",
      unpublishedError?.code === "P0013",
      unpublishedError?.code
    )

    await admin
      .from("stores")
      .update({ status: "PUBLISHED" })
      .eq("id", outsider!.storeId)

    await admin
      .from("products")
      .update({ availability: "SOLD_OUT" })
      .eq("id", outsider!.productId)

    const { error: unavailableError } = await createOrder(outsider, {
      idempotencyKey: `order-${RUN_ID}-soldout`,
    })

    check(
      "a sold-out product refuses orders",
      unavailableError?.code === "P0014",
      unavailableError?.code
    )

    await admin
      .from("products")
      .update({ availability: "AVAILABLE" })
      .eq("id", outsider!.productId)

    const { error: badQuantity } = await createOrder(outsider, {
      quantity: 0,
      idempotencyKey: `order-${RUN_ID}-qty`,
    })

    check("a zero quantity is rejected", badQuantity?.code === "22023", badQuantity?.code)

    const { error: noKey } = await admin.rpc("create_order", {
      target_store_id: outsider!.storeId,
      order_quantity: 1,
      customer_data: { email: "someone@example.com" },
      target_variant_id: null,
      idempotency_key: null,
    })

    check(
      "an order without an idempotency key is rejected",
      noKey?.code === "22023",
      noKey?.code
    )

    const { error: badEmail } = await admin.rpc("create_order", {
      target_store_id: outsider!.storeId,
      order_quantity: 1,
      customer_data: { email: "not-an-email" },
      target_variant_id: null,
      idempotency_key: `order-${RUN_ID}-bademail`,
    })

    check("an invalid email is rejected", badEmail?.code === "22023", badEmail?.code)

    // A refused order must not leave a slot held. `outsider` has had five
    // refusals at this point, all of which must have released or never taken
    // their reservation.
    check(
      "refused orders hold no slots",
      (await usage(outsider!, "orders.monthly"))?.reserved === 0,
      await usage(outsider!, "orders.monthly")
    )

    // -----------------------------------------------------------------------
    // A variant price wins over the product price
    // -----------------------------------------------------------------------

    const { data: variant } = await admin
      .from("product_variants")
      .insert({
        workspace_id: outsider!.workspaceId,
        product_id: outsider!.productId,
        name: "Large",
        price_minor: 9900,
      })
      .select("id")
      .single()

    const { data: variantOrder, error: variantError } = await createOrder(
      outsider!,
      {
        idempotencyKey: `order-${RUN_ID}-variant`,
        variantId: variant?.id,
      }
    )

    check(
      "the selected variant's price is what the order records",
      !variantError &&
        variantOrder?.total_minor === 9900 &&
        variantOrder?.subtotal_minor === 9900,
      { error: variantError?.message, total: variantOrder?.total_minor }
    )

    // The exploit this rule exists to stop: a product sold as options is
    // advertised at its base price, so an order that names no option would pay
    // that figure for whichever option the shopper liked on the page.
    const { error: noVariantError } = await createOrder(outsider!, {
      idempotencyKey: `order-${RUN_ID}-no-variant`,
    })

    check(
      "an order for a product with options must name one",
      noVariantError?.code === "P0015",
      { code: noVariantError?.code, message: noVariantError?.message }
    )

    // -----------------------------------------------------------------------
    // Function access
    // -----------------------------------------------------------------------

    const clientAttempt = await owner.client.rpc("create_order", {
      target_store_id: owner.storeId,
      order_quantity: 1,
      customer_data: { email: "attacker@example.com" },
      target_variant_id: null,
      idempotency_key: `order-${RUN_ID}-client`,
    })

    check(
      "a signed-in client cannot create an order directly",
      Boolean(clientAttempt.error),
      clientAttempt.error?.code
    )

    const anon = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const anonAttempt = await anon.rpc("create_order", {
      target_store_id: owner.storeId,
      order_quantity: 1,
      customer_data: { email: "attacker@example.com" },
      target_variant_id: null,
      idempotency_key: `order-${RUN_ID}-anon`,
    })

    check(
      "an anonymous caller cannot create an order",
      Boolean(anonAttempt.error),
      anonAttempt.error?.code
    )

    // -----------------------------------------------------------------------
    // Direct writes are impossible
    // -----------------------------------------------------------------------
    // The whole point of the grant design: a client that could UPDATE an order
    // could set its own total, or claim its own payment succeeded.
    const { data: forged, error: forgeError } = await owner.client
      .from("orders")
      .update({ status: "PAID", paid_at: new Date().toISOString() })
      .eq("id", order?.id ?? "")
      .select()

    check(
      "a client cannot mark its own order paid",
      Boolean(forgeError) || (forged ?? []).length === 0,
      { error: forgeError?.message, rows: forged?.length }
    )

    const { data: forgedTotal } = await owner.client
      .from("orders")
      .update({ total_minor: 1 })
      .eq("id", order?.id ?? "")
      .select()

    check(
      "a client cannot rewrite an order total",
      (forgedTotal ?? []).length === 0,
      forgedTotal
    )

    const { error: directOrderInsert } = await owner.client
      .from("orders")
      .insert({
        workspace_id: owner.workspaceId,
        store_id: owner.storeId,
        status: "PAID",
        currency: "USD",
        subtotal_minor: 0,
        total_minor: 0,
        customer_email: "attacker@example.com",
        idempotency_key: `direct-${RUN_ID}`,
      })

    check(
      "a client cannot insert an order directly",
      Boolean(directOrderInsert),
      directOrderInsert?.message
    )

    // -----------------------------------------------------------------------
    // Payment
    // -----------------------------------------------------------------------

    const { data: attempt, error: attemptError } = await admin.rpc(
      "create_payment_attempt",
      {
        target_order_id: order?.id,
        payment_provider_key: PROVIDER,
        attempt_idempotency_key: `attempt-${RUN_ID}-1`,
        payment_return_url: `https://${PLATFORM_DOMAIN}/storefront/payment/return`,
        payment_cancel_url: null,
        attempt_expires_at: null,
      }
    )

    check("a payment attempt can be created", !attemptError && !!attempt, {
      error: attemptError?.message,
    })

    check(
      "the attempt's amount is copied from the order",
      attempt?.amount_minor === order?.total_minor &&
        attempt?.currency === order?.currency,
      { amount: attempt?.amount_minor, currency: attempt?.currency }
    )

    const { error: clientAttemptError } = await owner.client.rpc(
      "create_payment_attempt",
      {
        target_order_id: order?.id,
        payment_provider_key: PROVIDER,
        attempt_idempotency_key: `attempt-${RUN_ID}-client`,
      }
    )

    check(
      "a signed-in client cannot create a payment attempt",
      Boolean(clientAttemptError),
      clientAttemptError?.code
    )

    const { error: clientApplyError } = await owner.client.rpc(
      "apply_payment_result",
      {
        payment_provider_key: PROVIDER,
        reported_event_id: `evt-${RUN_ID}-client`,
        reported_reference: `ref-${RUN_ID}`,
        reported_outcome: "SUCCEEDED",
        reported_amount_minor: order?.total_minor,
        reported_currency: order?.currency,
      }
    )

    check(
      "a signed-in client cannot apply a payment result",
      Boolean(clientApplyError),
      clientApplyError?.code
    )

    const reference = `ref-${RUN_ID}`

    const { error: pendingError } = await admin.rpc(
      "mark_payment_attempt_pending",
      {
        target_attempt_id: attempt?.id,
        attempt_provider_reference: reference,
        attempt_metadata: { checkout_session: "cs_test_123" },
      }
    )

    check("the attempt records the provider reference", !pendingError, {
      error: pendingError?.message,
    })

    // A callback claiming the wrong amount must not be believed.
    const { data: mismatch } = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-mismatch`,
      reported_reference: reference,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: 100,
      reported_currency: "USD",
      provider_event_type: "payment.succeeded",
      raw_payload: { id: `evt-${RUN_ID}-mismatch` },
    })

    check(
      "a callback reporting the wrong amount is rejected",
      mismatch?.[0]?.applied === false &&
        typeof mismatch?.[0]?.rejection_reason === "string",
      mismatch?.[0]
    )

    const { data: afterMismatch } = await admin
      .from("orders")
      .select("status, paid_at")
      .eq("id", order?.id ?? "")
      .single()

    check(
      "a rejected callback leaves the order unpaid",
      afterMismatch?.status === "PENDING_PAYMENT" && afterMismatch.paid_at === null,
      afterMismatch
    )

    // The real callback.
    const beforePayment = await usage(owner, "orders.monthly")

    const { data: applied } = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-ok`,
      reported_reference: reference,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: order?.total_minor,
      reported_transaction_id: `testsettlement_${reference}`,
      reported_currency: "USD",
      provider_event_type: "payment.succeeded",
      raw_payload: { id: `evt-${RUN_ID}-ok` },
    })

    check(
      "a verified callback marks the order paid",
      applied?.[0]?.applied === true && applied?.[0]?.order_status === "PAID",
      applied?.[0]
    )

    const { data: settledAttempt } = await admin
      .from("payment_attempts")
      .select("provider_transaction_id")
      .eq("id", attempt?.id ?? "")
      .single()

    check(
      "the attempt keeps the provider's settlement id for a later refund",
      settledAttempt?.provider_transaction_id === `testsettlement_${reference}`,
      settledAttempt
    )

    const { data: paidOrder } = await admin
      .from("orders")
      .select("status, paid_at")
      .eq("id", order?.id ?? "")
      .single()

    check(
      "the order records when it was paid",
      paidOrder?.status === "PAID" && paidOrder.paid_at !== null,
      paidOrder
    )

    const committed = await usage(owner, "orders.monthly")

    check(
      "paying the order converts the held slot into a used one",
      committed?.used === (beforePayment?.used ?? 0) + 1 &&
        committed?.reserved === (beforePayment?.reserved ?? 0) - 1,
      { before: beforePayment, after: committed }
    )

    const { data: queued } = await admin
      .from("tenant_outbox_events")
      .select("topic, payload")
      .eq("workspace_id", workspaceId)

    check(
      "a paid order queues its side effects instead of doing them inline",
      queued?.length === 1 &&
        queued[0].topic === "order.paid" &&
        queued[0].payload?.orderId === order?.id,
      queued
    )

    // -----------------------------------------------------------------------
    // Exactly once
    // -----------------------------------------------------------------------

    const { data: duplicate } = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-ok`,
      reported_reference: reference,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: order?.total_minor,
      reported_transaction_id: `testsettlement_${reference}`,
      reported_currency: "USD",
      raw_payload: { id: `evt-${RUN_ID}-ok` },
    })

    check(
      "a redelivered event is recognised and changes nothing",
      duplicate?.[0]?.applied === false &&
        duplicate?.[0]?.order_status === "PAID",
      duplicate?.[0]
    )

    // A *different* event id for the same payment is the dangerous case: dedup
    // by event id does not catch it, so the status guard has to.
    const { data: secondEvent } = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-ok-duplicate`,
      reported_reference: reference,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: order?.total_minor,
      reported_transaction_id: `testsettlement_${reference}`,
      reported_currency: "USD",
      raw_payload: { id: `evt-${RUN_ID}-ok-duplicate` },
    })

    check(
      "a second success event does not pay the order twice",
      secondEvent?.[0]?.order_status === "PAID",
      secondEvent?.[0]
    )

    const afterSecondEvent = await usage(owner, "orders.monthly")

    check(
      "a duplicate success does not double-count usage",
      afterSecondEvent?.used === committed?.used &&
        afterSecondEvent?.reserved === committed?.reserved,
      { before: committed, after: afterSecondEvent }
    )

    const { data: outboxAfter } = await admin
      .from("tenant_outbox_events")
      .select("id")
      .eq("workspace_id", workspaceId)

    check(
      "a duplicate success does not queue a second event",
      outboxAfter?.length === 1,
      outboxAfter?.length
    )

    // -----------------------------------------------------------------------
    // A failed attempt is recoverable, a cancelled one is not
    // -----------------------------------------------------------------------

    const beforeRetry = await usage(owner, "orders.monthly")

    const { data: retryOrder } = await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-retry`,
    })

    const { data: retryAttempt } = await admin.rpc("create_payment_attempt", {
      target_order_id: retryOrder?.id,
      payment_provider_key: PROVIDER,
      attempt_idempotency_key: `attempt-${RUN_ID}-retry`,
    })

    await admin.rpc("mark_payment_attempt_pending", {
      target_attempt_id: retryAttempt?.id,
      attempt_provider_reference: `ref-${RUN_ID}-retry`,
    })

    await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-failed`,
      reported_reference: `ref-${RUN_ID}-retry`,
      reported_outcome: "FAILED",
      raw_payload: { id: `evt-${RUN_ID}-failed` },
    })

    const { data: afterFailure } = await admin
      .from("orders")
      .select("status")
      .eq("id", retryOrder?.id ?? "")
      .single()

    check(
      "a declined payment leaves the order open for another attempt",
      afterFailure?.status === "PENDING_PAYMENT",
      afterFailure
    )

    const { data: secondAttempt, error: secondAttemptError } = await admin.rpc(
      "create_payment_attempt",
      {
        target_order_id: retryOrder?.id,
        payment_provider_key: PROVIDER,
        attempt_idempotency_key: `attempt-${RUN_ID}-retry-2`,
      }
    )

    check(
      "a second attempt is allowed after a failure",
      !secondAttemptError && !!secondAttempt,
      secondAttemptError?.message
    )

    await admin.rpc("mark_payment_attempt_pending", {
      target_attempt_id: secondAttempt?.id,
      attempt_provider_reference: `ref-${RUN_ID}-retry-2`,
    })

    await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-cancelled`,
      reported_reference: `ref-${RUN_ID}-retry-2`,
      reported_outcome: "CANCELLED",
      raw_payload: { id: `evt-${RUN_ID}-cancelled` },
    })

    const { data: afterCancellation } = await admin
      .from("orders")
      .select("status, cancelled_at")
      .eq("id", retryOrder?.id ?? "")
      .single()

    check(
      "cancelling the last live attempt ends the order",
      afterCancellation?.status === "CANCELLED" &&
        afterCancellation.cancelled_at !== null,
      afterCancellation
    )

    // The order held a slot while it was live, and gives it back now that the
    // buy will never happen. `used` must not move: nothing was ever paid.
    const afterCancelUsage = await usage(owner, "orders.monthly")

    check(
      "a cancelled order returns its slot",
      afterCancelUsage?.reserved === beforeRetry?.reserved &&
        afterCancelUsage?.used === beforeRetry?.used,
      { before: beforeRetry, after: afterCancelUsage }
    )

    // -----------------------------------------------------------------------
    // Fulfilment
    // -----------------------------------------------------------------------

    // Called as the owner, not as the service role: the point of this function
    // is the membership and role check inside it, which a service-role call
    // would skip past entirely (auth.uid() is null there).
    const { data: fulfillment, error: fulfillmentError } = await owner.client.rpc(
      "update_order_fulfillment",
      {
        target_order_id: order?.id,
        next_status: "PROCESSING",
        merchant_note: "Packed",
      }
    )

    check(
      "an order can be moved to processing",
      !fulfillmentError && fulfillment?.status === "PROCESSING",
      { error: fulfillmentError?.message, status: fulfillment?.status }
    )

    const { data: fulfillmentHistory } = await admin
      .from("order_status_history")
      .select("from_status, to_status, reason, changed_by")
      .eq("order_id", order?.id ?? "")
      .eq("to_status", "PROCESSING")

    check(
      "the fulfilment change is attributed to the member who made it",
      fulfillmentHistory?.length === 1 &&
        fulfillmentHistory[0].from_status === "PAID" &&
        fulfillmentHistory[0].reason === "Packed" &&
        fulfillmentHistory[0].changed_by === owner.userId,
      fulfillmentHistory
    )

    const { error: reopenError } = await owner.client.rpc(
      "update_order_fulfillment",
      {
        target_order_id: order?.id,
        next_status: "PAID",
        merchant_note: null,
      }
    )

    check(
      "fulfilment cannot set an order back to paid",
      reopenError?.code === "P0019",
      reopenError?.code
    )

    const { error: skipError } = await owner.client.rpc(
      "update_order_fulfillment",
      {
        target_order_id: retryOrder?.id,
        next_status: "COMPLETED",
        merchant_note: null,
      }
    )

    check(
      "an unpaid order cannot be completed",
      skipError?.code === "P0019",
      skipError?.code
    )

    const { error: outsiderFulfillment } = await outsider.client.rpc(
      "update_order_fulfillment",
      {
        target_order_id: order?.id,
        next_status: "COMPLETED",
        merchant_note: null,
      }
    )

    check(
      "a non-member cannot advance another workspace's order",
      outsiderFulfillment?.code === "42501",
      outsiderFulfillment?.code
    )

    // STAFF holds order.view but not order.manage, so they may read an order
    // and must not be able to advance it.
    const staffEmail = `commerce-staff-${RUN_ID}@example.com`

    const { data: staffUser } = await admin.auth.admin.createUser({
      email: staffEmail,
      password: PASSWORD,
      email_confirm: true,
    })

    staffUserId = staffUser?.user?.id

    const staffClient = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    await staffClient.auth.signInWithPassword({
      email: staffEmail,
      password: PASSWORD,
    })

    await admin.from("workspace_memberships").insert({
      workspace_id: workspaceId,
      user_id: staffUserId,
      role: "STAFF",
      status: "ACTIVE",
    })

    const { error: staffFulfillment } = await staffClient.rpc(
      "update_order_fulfillment",
      {
        target_order_id: order?.id,
        next_status: "COMPLETED",
        merchant_note: null,
      }
    )

    check(
      "STAFF cannot advance an order",
      staffFulfillment?.code === "42501",
      staffFulfillment?.code
    )

    const { data: staffRead } = await staffClient
      .from("orders")
      .select("id, status")
      .eq("id", order?.id ?? "")

    check(
      "STAFF can still read the order they are allowed to see",
      staffRead?.length === 1,
      staffRead
    )

    // -----------------------------------------------------------------------
    // Refunds
    // -----------------------------------------------------------------------
    // Two phases like a payment: requesting records the intent and moves the
    // order, settling records what the provider did with it.

    const { data: refund, error: refundError } = await admin.rpc(
      "request_order_refund",
      {
        target_order_id: order?.id,
        refund_reason: "Damaged in transit",
        requested_by: owner.userId,
      }
    )

    check(
      "a paid order can be refunded",
      !refundError && refund?.status === "PENDING",
      { error: refundError?.message, status: refund?.status }
    )

    check(
      "the refund records the payment it reverses",
      refund?.provider_key === PROVIDER &&
        refund?.provider_reference === reference &&
        refund?.provider_transaction_id === `testsettlement_${reference}` &&
        refund?.amount_minor === order?.total_minor,
      {
        provider: refund?.provider_key,
        amount: refund?.amount_minor,
        expected: order?.total_minor,
      }
    )

    const { data: awaitingRefund } = await admin
      .from("orders")
      .select("status")
      .eq("id", order?.id ?? "")
      .single()

    check(
      "requesting a refund holds the order at REFUND_PENDING",
      awaitingRefund?.status === "REFUND_PENDING",
      awaitingRefund
    )

    const { data: settled, error: settleError } = await admin.rpc(
      "settle_order_refund",
      {
        target_refund_id: refund?.id,
        reported_refund_id: "testrefund_0001",
        reported_outcome: "REFUNDED",
      }
    )

    check(
      "settling a refund marks the order refunded",
      !settleError && settled?.status === "REFUNDED",
      { error: settleError?.message, status: settled?.status }
    )

    const { data: refundHistory } = await admin
      .from("order_status_history")
      .select("from_status, to_status, reason")
      .eq("order_id", order?.id ?? "")
      .eq("to_status", "REFUNDED")

    check(
      "the refund is recorded in the order's history",
      refundHistory?.length === 1 &&
        refundHistory[0].from_status === "REFUND_PENDING" &&
        (refundHistory[0].reason ?? "").includes(PROVIDER),
      refundHistory
    )

    const { data: refundOutbox } = await admin
      .from("tenant_outbox_events")
      .select("topic")
      .eq("topic", "order.refunded")

    check(
      "a completed refund queues a notification rather than sending one inline",
      refundOutbox?.length === 1,
      refundOutbox
    )

    // The index that makes a second refund impossible, not just the status
    // guard - two concurrent requests would both pass that.
    const { error: secondRefund } = await admin.rpc("request_order_refund", {
      target_order_id: order?.id,
      refund_reason: "Again",
      requested_by: owner.userId,
    })

    check(
      "an order cannot be refunded twice",
      Boolean(secondRefund),
      { code: secondRefund?.code, message: secondRefund?.message }
    )

    // -----------------------------------------------------------------------
    // Who may refund, and what may be refunded
    // -----------------------------------------------------------------------

    const { data: unpaidOrder } = await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-unpaid-refund`,
    })

    const { error: unpaidRefundError } = await admin.rpc(
      "request_order_refund",
      {
        target_order_id: unpaidOrder?.id,
        refund_reason: "Never paid",
        requested_by: owner.userId,
      }
    )

    check(
      "an unpaid order cannot be refunded",
      unpaidRefundError?.code === "P0021",
      unpaidRefundError?.code
    )

    const { error: staffRefundError } = await staffClient.rpc(
      "request_order_refund",
      {
        target_order_id: unpaidOrder?.id,
        refund_reason: "Staff attempt",
        requested_by: null,
      }
    )

    check(
      "STAFF cannot refund",
      staffRefundError?.code === "42501",
      staffRefundError?.code
    )

    // A failed refund restores the order rather than leaving a paid order
    // looking like a refund is in flight.
    const { data: failedRefund } = await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-failed-refund`,
    })

    const { data: failedAttempt } = await admin.rpc("create_payment_attempt", {
      target_order_id: failedRefund?.id,
      payment_provider_key: PROVIDER,
      attempt_idempotency_key: `attempt-${RUN_ID}-failed-refund`,
    })

    await admin.rpc("mark_payment_attempt_pending", {
      target_attempt_id: failedAttempt?.id,
      attempt_provider_reference: `ref-${RUN_ID}-failed-refund`,
    })

    await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `evt-${RUN_ID}-failed-refund`,
      reported_reference: `ref-${RUN_ID}-failed-refund`,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: failedRefund?.total_minor,
      reported_transaction_id: `testsettlement_ref-${RUN_ID}-failed-refund`,
      reported_currency: failedRefund?.currency,
      raw_payload: { id: `evt-${RUN_ID}-failed-refund` },
    })

    const { data: refundToFail, error: refundToFailError } = await admin.rpc(
      "request_order_refund",
      {
        target_order_id: failedRefund?.id,
        refund_reason: "Provider will refuse",
        requested_by: owner.userId,
      }
    )

    const { data: restored } = await admin.rpc("settle_order_refund", {
      target_refund_id: refundToFail?.id,
      reported_refund_id: undefined,
      reported_outcome: "FAILED",
      reported_error: "The provider refused",
    })

    check(
      "a failed refund returns the order to the status it had",
      restored?.status === "PAID",
      {
        status: restored?.status,
        requestError: refundToFailError?.message,
        requestErrorCode: refundToFailError?.code,
      }
    )

    // Re-running a settled refund must not move the order again.
    const { data: replayed } = await admin.rpc("settle_order_refund", {
      target_refund_id: refund?.id,
      reported_refund_id: "testrefund_0001",
      reported_outcome: "FAILED",
      reported_error: "late duplicate",
    })

    check(
      "a duplicate settlement cannot un-refund an order",
      replayed?.status === "REFUNDED",
      replayed?.status
    )

    // -----------------------------------------------------------------------
    // The outbox has a consumer
    // -----------------------------------------------------------------------
    // Everything after a payment is committed goes through this queue. The rows
    // were always written; until now nothing read them, so a merchant was never
    // told they had made a sale.

    type ClaimedEvent = {
      id: string
      status: string
      last_error: string | null
      delivered_at: string | null
    }

    const { data: claimed, error: claimError } = await admin.rpc(
      "claim_outbox_events",
      { p_limit: 10 }
    )

    const claimedEvents = (claimed ?? []) as ClaimedEvent[]

    check(
      "the outbox hands out its pending events",
      !claimError && (claimed?.length ?? 0) >= 1,
      { error: claimError?.message, claimed: claimed?.length }
    )

    check(
      "a claimed event is marked in flight",
      claimedEvents.every((event) => event.status === "PROCESSING"),
      claimedEvents.map((event) => event.status)
    )

    // The lease is what stops two drains sending the same email. Without it a
    // scheduled sweep overlapping a manual one delivers everything twice.
    const { data: secondClaim } = await admin.rpc("claim_outbox_events", {
      p_limit: 10,
    })

    const claimedIds = new Set(claimedEvents.map((event) => event.id))

    check(
      "an event already in flight is not handed out again",
      ((secondClaim ?? []) as ClaimedEvent[]).every(
        (event) => !claimedIds.has(event.id)
      ),
      secondClaim?.length
    )

    const { data: delivered, error: deliverError } = await admin.rpc(
      "settle_outbox_event",
      { p_event_id: claimed?.[0]?.id, p_delivered: true }
    )

    check(
      "settling marks an event delivered",
      !deliverError &&
        delivered?.status === "DELIVERED" &&
        delivered?.delivered_at !== null,
      { error: deliverError?.message, status: delivered?.status }
    )

    // A failure comes back for another attempt rather than vanishing.
    //
    // Given an event of its own rather than reusing one from the claim above:
    // those are all in flight now, so a second claim returns nothing and the
    // assertion would pass for the wrong reason.
    const { data: fresh } = await admin
      .from("tenant_outbox_events")
      .insert({
        workspace_id: workspaceId,
        store_id: owner.storeId,
        topic: "order.paid",
        payload: { orderId: order?.id, amountMinor: 100, currency: "USD" },
        idempotency_key: `outbox-${RUN_ID}-retry`,
      })
      .select("id")
      .single()

    const { data: failing } = await admin.rpc("claim_outbox_events", {
      p_limit: 10,
    })

    const failingEvent = ((failing ?? []) as ClaimedEvent[]).find(
      (event) => event.id === fresh?.id
    )

    const { data: retried } = await admin.rpc("settle_outbox_event", {
      p_event_id: failingEvent?.id,
      p_delivered: false,
      p_error: "the provider was down",
    })

    check(
      "a failed delivery returns to the queue with the error attached",
      retried?.status === "PENDING" && retried?.last_error !== null,
      { status: retried?.status, error: retried?.last_error }
    )

    // -----------------------------------------------------------------------
    // Customer notes
    // -----------------------------------------------------------------------
    // RLS is the boundary here, not the action: the policy allows an ADMIN and
    // nothing else, so a STAFF client writing directly must change no rows.

    // Looked up here rather than reusing a customer from later in the suite: the
    // declaration order of this file is not something a test should depend on.
    const { data: notesCustomers } = await admin
      .from("customers")
      .select("id")
      .eq("workspace_id", workspaceId)
      .limit(1)

    const notesCustomerId = notesCustomers?.[0]?.id

    const { data: staffNotes } = await staffClient
      .from("customers")
      .update({ notes: "written by staff" })
      .eq("id", notesCustomerId ?? "")
      .select("id")

    check(
      "STAFF cannot edit customer notes",
      (staffNotes ?? []).length === 0,
      staffNotes
    )

    const { data: ownerNotes } = await owner.client
      .from("customers")
      .update({ notes: "Prefers email contact." })
      .eq("id", notesCustomerId ?? "")
      .select("id")

    check(
      "an owner can edit customer notes",
      (ownerNotes ?? []).length === 1,
      ownerNotes
    )

    // -----------------------------------------------------------------------
    // Tenant isolation
    // -----------------------------------------------------------------------

    const { data: stolenOrder } = await outsider.client
      .from("orders")
      .select("id, total_minor")
      .eq("id", order?.id ?? "")

    check(
      "a non-member cannot read another workspace's order",
      stolenOrder?.length === 0,
      stolenOrder
    )

    const { data: stolenItems } = await outsider.client
      .from("order_items")
      .select("id")
      .eq("order_id", order?.id ?? "")

    check(
      "a non-member cannot read another workspace's line items",
      stolenItems?.length === 0,
      stolenItems
    )

    const { data: stolenHistory } = await outsider.client
      .from("order_status_history")
      .select("id")
      .eq("order_id", order?.id ?? "")

    check(
      "a non-member cannot read another workspace's order history",
      stolenHistory?.length === 0,
      stolenHistory
    )

    const { data: stolenCustomers } = await outsider.client
      .from("customers")
      .select("id, email")
      .eq("workspace_id", workspaceId)

    check(
      "a non-member cannot read another workspace's customers",
      stolenCustomers?.length === 0,
      stolenCustomers
    )

    const { data: stolenAttempts } = await outsider.client
      .from("payment_attempts")
      .select("id, provider_reference")
      .eq("order_id", order?.id ?? "")

    check(
      "a non-member cannot read another workspace's payment attempts",
      stolenAttempts?.length === 0,
      stolenAttempts
    )

    // Raw provider payloads are readable by nobody but the service role, not
    // even the merchant who owns the order (requirement 26).
    const { data: ownEvents, error: eventsError } = await owner.client
      .from("payment_events")
      .select("id")
      .eq("workspace_id", workspaceId)

    check(
      "even the owning workspace cannot read raw provider payloads",
      Boolean(eventsError) || (ownEvents ?? []).length === 0,
      { error: eventsError?.message, rows: ownEvents?.length }
    )

    const { data: ownOrders } = await owner.client
      .from("orders")
      .select("id")
      .eq("workspace_id", workspaceId)

    check(
      "a member can still read their own orders",
      (ownOrders?.length ?? 0) >= 2,
      ownOrders?.length
    )

    // -----------------------------------------------------------------------
    // The customer list is per workspace, not global
    // -----------------------------------------------------------------------

    const sharedEmail = `shared-${RUN_ID}@example.com`

    await createOrder(owner, {
      idempotencyKey: `order-${RUN_ID}-shared-a`,
      email: sharedEmail,
    })
    await createOrder(outsider!, {
      idempotencyKey: `order-${RUN_ID}-shared-b`,
      email: sharedEmail,
      // This product gained an option earlier in this suite, and an order for it
      // must name one.
      variantId: variant?.id,
    })

    const { data: ownerCustomer } = await admin
      .from("customers")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("email_normalized", sharedEmail)
    const { data: outsiderCustomer } = await admin
      .from("customers")
      .select("id")
      .eq("workspace_id", outsider!.workspaceId)
      .eq("email_normalized", sharedEmail)

    check(
      "the same shopper is a separate customer in each workspace",
      ownerCustomer?.length === 1 &&
        outsiderCustomer?.length === 1 &&
        ownerCustomer[0].id !== outsiderCustomer[0].id,
      {
        owner: ownerCustomer?.[0]?.id,
        outsider: outsiderCustomer?.[0]?.id,
      }
    )

    // -----------------------------------------------------------------------
    // The monthly order limit
    // -----------------------------------------------------------------------
    // Squeezed to one slot rather than creating fifty orders: the limit and the
    // reservation are the same mechanism either way, and this keeps the suite
    // honest about what it is testing.
    const limitedFixture = outsider!
    const limited = limitedFixture.workspaceId

    const { data: limitStore } = await admin
      .from("stores")
      .insert({
        workspace_id: limited,
        name: "Limit Store",
        subdomain: `limit-${RUN_ID}`,
        created_by: limitedFixture.userId,
        status: "PUBLISHED",
      })
      .select("id")
      .single()

    const { data: limitProduct, error: limitProductError } = await admin
      .from("products")
      .insert({
        workspace_id: limited,
        store_id: limitStore?.id,
        title: "Limit Product",
        price_minor: 1000,
        currency: "USD",
        availability: "AVAILABLE",
      })
      .select("id")
      .single()

    check(
      "a second store was set up for the limit check",
      !limitProductError && !!limitProduct,
      limitProductError?.message
    )

    const beforeLimit = await usage(limitedFixture, "orders.monthly")

    const { error: limitStoreError } = await createOrder(limitedFixture, {
      idempotencyKey: `order-${RUN_ID}-limit-a`,
      storeId: limitStore?.id,
    })

    check(
      "the first order against a fresh counter succeeds",
      !limitStoreError,
      limitStoreError?.message
    )

    const afterLimitOrder = await usage(limitedFixture, "orders.monthly")

    check(
      "a live order holds exactly one slot",
      afterLimitOrder?.used === beforeLimit?.used &&
        afterLimitOrder?.reserved === (beforeLimit?.reserved ?? 0) + 1,
      { before: beforeLimit, after: afterLimitOrder }
    )

    // The limit is lowered on the **plan**, not on the counter. The counter's
    // `hard_limit` governs reservation, which now allows overage for orders; what
    // decides whether a merchant can *see* an order is the plan's entitlement.
    const { data: limitPlan } = await admin
      .from("subscriptions")
      .select("plan_version_id")
      .eq("workspace_id", limited)
      .single()

    // Kept so it can be put back. This is the FREE plan - the plan every other
    // fixture in the project is created on - and a suite that leaves its order
    // limit at 1 breaks the next thing that runs, in a way that looks like a bug
    // in whatever ran second.
    const { data: originalLimitRow } = await admin
      .from("plan_entitlements")
      .select("value")
      .eq("plan_version_id", limitPlan?.plan_version_id ?? "")
      .eq("feature_key", "orders.monthly")
      .single()

    const originalLimit = originalLimitRow?.value ?? 50

    await admin
      .from("plan_entitlements")
      .update({ value: 1 })
      .eq("plan_version_id", limitPlan?.plan_version_id ?? "")
      .eq("feature_key", "orders.monthly")

    const { data: overLimitOrder, error: overLimitError } = await createOrder(
      limitedFixture,
      {
        idempotencyKey: `order-${RUN_ID}-limit-b`,
        storeId: limitStore?.id,
      }
    )

    check(
      "an order past the monthly limit is still accepted",
      !overLimitError && Boolean(overLimitOrder),
      { code: overLimitError?.code, message: overLimitError?.message }
    )

    // Relative rather than an absolute ordinal: earlier cases in this file put
    // orders on the same store, and a test that hardcodes "the second one" breaks
    // the next time somebody adds a case above it.
    check(
      "the order records where it sits in the period",
      typeof overLimitOrder?.order_sequence === "number" &&
        overLimitOrder.order_sequence > 1 &&
        typeof overLimitOrder?.period_start === "string",
      {
        sequence: overLimitOrder?.order_sequence,
        period: overLimitOrder?.period_start,
      }
    )

    // The merchant is the one the limit applies to, so the read is what matters:
    // the row exists and they cannot see it.
    // Read across the whole workspace rather than one store: orders in this
    // fixture span two stores and the sequence is per workspace, so a per-store
    // assumption about which order is which is a trap.
    const { data: memberSees, error: memberSeesError } = await limitedFixture.client
      .from("orders")
      .select("id, order_sequence")
      .eq("workspace_id", limited)

    const visibleCount = memberSees?.length ?? 0

    check(
      "a withheld order is invisible to the merchant",
      !memberSeesError &&
        !(memberSees ?? []).some((row) => row.id === overLimitOrder?.id) &&
        (memberSees ?? []).every((row) => (row.order_sequence ?? 0) <= 1),
      {
        error: memberSeesError?.message,
        rows: memberSees,
        withheldId: overLimitOrder?.id,
      }
    )

    const { data: withheldFlag } = await limitedFixture.client.rpc(
      "is_order_withheld",
      { target_order_id: overLimitOrder?.id }
    )

    check(
      "the order can be identified as withheld rather than missing",
      withheldFlag === true,
      withheldFlag
    )

    const { data: limitedSummary } = await limitedFixture.client.rpc(
      "workspace_commerce_summary",
      { target_workspace_id: limited }
    )

    check(
      "the merchant is told there is something to upgrade for",
      (limitedSummary?.[0]?.orders_withheld ?? 0) >= 1 &&
        limitedSummary?.[0]?.orders_total ===
          visibleCount + (limitedSummary?.[0]?.orders_withheld ?? 0),
      { summary: limitedSummary?.[0], visibleCount }
    )

    const afterLimitAccept = await usage(limitedFixture, "orders.monthly")

    check(
      "the withheld order still consumed a slot, over the limit",
      afterLimitAccept?.reserved === (afterLimitOrder?.reserved ?? 0) + 1,
      { before: afterLimitOrder, after: afterLimitAccept }
    )

    // The point of comparing at read time: paying reveals what was already
    // placed, rather than starting from the next period.
    await admin
      .from("plan_entitlements")
      .update({ value: 5 })
      .eq("plan_version_id", limitPlan?.plan_version_id ?? "")
      .eq("feature_key", "orders.monthly")

    const { data: afterUpgrade } = await limitedFixture.client
      .from("orders")
      .select("id")
      .eq("workspace_id", limited)

    const { data: upgradedSummary } = await limitedFixture.client.rpc(
      "workspace_commerce_summary",
      { target_workspace_id: limited }
    )

    check(
      "raising the plan's limit reveals the order immediately",
      (afterUpgrade ?? []).some((row) => row.id === overLimitOrder?.id) &&
        upgradedSummary?.[0]?.orders_withheld === 0 &&
        (afterUpgrade?.length ?? 0) > visibleCount,
      {
        visible: afterUpgrade?.length,
        withheldNow: upgradedSummary?.[0]?.orders_withheld,
      }
    )

    await admin
      .from("plan_entitlements")
      .update({ value: originalLimit })
      .eq("plan_version_id", limitPlan?.plan_version_id ?? "")
      .eq("feature_key", "orders.monthly")

    const { data: restoredLimit } = await admin
      .from("plan_entitlements")
      .select("value")
      .eq("plan_version_id", limitPlan?.plan_version_id ?? "")
      .eq("feature_key", "orders.monthly")
      .single()

    check(
      "the plan's limit is put back for whatever runs next",
      restoredLimit?.value === originalLimit,
      { restored: restoredLimit?.value, original: originalLimit }
    )
  // -----------------------------------------------------------------------
  // Abandoned orders give their slot back
  // -----------------------------------------------------------------------
  // A shopper who closes the tab on the payment page leaves an order holding a
  // plan slot that nothing ever resolves. Left alone, a merchant's allowance
  // shrinks with every abandoned cart and they cannot reclaim it.
  {
    const { data: abandonStore } = await admin
      .from("stores")
      .insert({
        workspace_id: abandonOwner!.workspaceId,
        name: "Abandon Store",
        subdomain: `abandon-${RUN_ID}`,
        created_by: abandonOwner!.userId,
        status: "PUBLISHED",
      })
      .select("id")
      .single()

    await admin.from("products").insert({
      workspace_id: abandonOwner!.workspaceId,
      store_id: abandonStore?.id,
      title: "Abandon Product",
      price_minor: 1000,
      currency: "USD",
      availability: "AVAILABLE",
    })

    const abandonedFixture: Fixture = {
      ...abandonOwner!,
      storeId: abandonStore!.id,
    }

    const { data: staleOrder } = await createOrder(abandonedFixture, {
      idempotencyKey: `order-${RUN_ID}-stale`,
    })

    const held = await usage(abandonedFixture, "orders.monthly")

    check(
      "an unpaid order holds a slot",
      held?.used === 0 && held?.reserved === 1,
      held
    )

    // Backdated rather than waited for: the default window is a day, and a test
    // that sleeps is not a test.
    await admin
      .from("orders")
      .update({ created_at: new Date(Date.now() - 48 * 3600_000).toISOString() })
      .eq("id", staleOrder?.id ?? "")

    const { data: cancelledCount, error: sweepError } = await admin.rpc(
      "expire_abandoned_orders"
    )

    check(
      "the sweep cancels an abandoned order",
      !sweepError && cancelledCount === 1,
      { error: sweepError?.message, cancelled: cancelledCount }
    )

    const { data: afterSweep } = await admin
      .from("orders")
      .select("status, cancelled_at")
      .eq("id", staleOrder?.id ?? "")
      .single()

    check(
      "the abandoned order is cancelled and stamped",
      afterSweep?.status === "CANCELLED" && afterSweep.cancelled_at !== null,
      afterSweep
    )

    const released = await usage(abandonedFixture, "orders.monthly")

    check(
      "the sweep returns the slot",
      released?.reserved === 0 && released?.used === 0,
      released
    )

    const { data: sweptAttempts } = await admin
      .from("payment_attempts")
      .select("status")
      .eq("order_id", staleOrder?.id ?? "")

    check(
      "its payment attempts are closed as expired",
      (sweptAttempts ?? []).every((row) => row.status === "EXPIRED"),
      sweptAttempts
    )

    // ---------------------------------------------------------------------
    // The sweep runs when the limit is what is blocking an order
    // ---------------------------------------------------------------------
    // A merchant whose allowance is held by an abandoned cart should not have to
    // wait for a scheduled job. The slot is reclaimed at the moment it matters.
    const { data: secondStale } = await createOrder(abandonedFixture, {
      idempotencyKey: `order-${RUN_ID}-stale-2`,
    })

    await admin
      .from("orders")
      .update({ created_at: new Date(Date.now() - 48 * 3600_000).toISOString() })
      .eq("id", secondStale?.id ?? "")

    const { data: abandonCounter } = await admin
      .from("usage_counters")
      .select("id")
      .eq("workspace_id", abandonOwner!.workspaceId)
      .eq("resource_key", "orders.monthly")
      .gte("period_end", new Date().toISOString())
      .single()

    await admin
      .from("usage_counters")
      .update({ hard_limit: 1 })
      .eq("id", abandonCounter?.id ?? "")

    const { data: rescued, error: rescuedError } = await createOrder(
      abandonedFixture,
      { idempotencyKey: `order-${RUN_ID}-rescued` }
    )

    check(
      "an order is accepted once a stale hold is reclaimed",
      !rescuedError && Boolean(rescued),
      { error: rescuedError?.message, code: rescuedError?.code }
    )

    const afterRescue = await usage(abandonedFixture, "orders.monthly")

    check(
      "the reclaimed slot is the one the new order holds",
      afterRescue?.used === 0 && afterRescue?.reserved === 1,
      afterRescue
    )
  }

  } finally {
    for (const fixture of [owner, outsider, abandonOwner]) {
      if (fixture) {
        const { data: workspaces } = await admin
          .from("workspaces")
          .select("id")
          .eq("created_by", fixture.userId)

        for (const workspace of workspaces ?? []) {
          await admin.from("workspaces").delete().eq("id", workspace.id)
        }

        await admin.auth.admin.deleteUser(fixture.userId)
      }
    }

    // The STAFF member lives only in the owner's workspace, so deleting that
    // workspace removed the membership and only the account is left to clear.
    if (staffUserId) {
      await admin.auth.admin.deleteUser(staffUserId)
    }
  }

  console.log()
  finish("commerce")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
