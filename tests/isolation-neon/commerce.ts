/**
 * Commerce — Neon/PGlite port of tests/isolation/commerce.ts.
 *
 * Order creation, payment state machine, refunds, fulfilment, outbox and the
 * tenant boundary around all of them. Public checkout is invoked as the service
 * actor, matching the route's withServiceTransaction; browser attempts remain
 * user/public actors and must be refused.
 */
import {
  addMembership,
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()
const PROVIDER = "test_gateway"

type Order = {
  id: string
  public_id: string
  status: string
  total_minor: number
  subtotal_minor: number
  currency: string
  customer_id: string
  order_sequence: number
  period_start: unknown
  paid_at: unknown
  cancelled_at: unknown
}

type Fixture = {
  userId: string
  workspaceId: string
  storeId: string
  productId: string
  email: string
}

async function createUser(db: IsolationDb, name: string) {
  const user = await seedUser(db, {
    email: `commerce-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  return user
}

async function createFixture(db: IsolationDb, name: string): Promise<Fixture> {
  const user = await createUser(db, name)
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Workspace`,
    slug: `${name}-commerce-workspace`,
  })
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain: `${name}-commerce`,
  })

  const product = await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [store.id]
    )
    const result = await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability)
       values ($1, $2, $3, 2500, 'USD', 'AVAILABLE')
       returning id::text as id`,
      [workspace.id, store.id, `${name} Product`]
    )
    return (result.rows[0] as { id: string }).id
  })

  return {
    userId: user.id,
    workspaceId: workspace.id,
    storeId: store.id,
    productId: product,
    email: user.email,
  }
}

async function createOrder(
  db: IsolationDb,
  fixture: Fixture,
  options: {
    quantity?: number
    idempotencyKey: string | null
    email?: string
    variantId?: string | null
    storeId?: string
    customerData?: Record<string, unknown>
  }
) {
  return attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.create_order($1, $2, $3::jsonb, $4, $5)",
        [
          options.storeId ?? fixture.storeId,
          options.quantity ?? 1,
          JSON.stringify(
            options.customerData ?? {
              email: options.email ?? "shopper-commerce@example.com",
              name: "Test Shopper",
              phone: "+15550000000",
              notes: "Leave at the door",
              consent: { marketing: false },
            }
          ),
          options.variantId ?? null,
          options.idempotencyKey,
        ]
      )
      return result.rows[0] as Order
    })
  )
}

async function usage(
  db: IsolationDb,
  workspaceId: string,
  resourceKey: string
) {
  return db.service(async (client) => {
    const result = await client.query(
      "select used::text as used, reserved::text as reserved from public.get_usage($1, $2)",
      [workspaceId, resourceKey]
    )
    const row = result.rows[0] as
      | { used: string; reserved: string }
      | undefined
    return row
      ? { used: Number(row.used), reserved: Number(row.reserved) }
      : undefined
  })
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const outsider = await createFixture(db, "outsider")
  const abandonOwner = await createFixture(db, "abandon")
  const workspaceId = owner.workspaceId
  const shopperEmail = "shopper-commerce@example.com"

  // -------------------------------------------------------------------------
  // Order creation
  // -------------------------------------------------------------------------

  const orderResult = await createOrder(db, owner, {
    idempotencyKey: "order-1",
    email: shopperEmail,
  })
  check("a shopper can create an order", orderResult.ok, orderResult)
  if (!orderResult.ok) return
  const order = orderResult.value

  check(
    "the order starts awaiting payment",
    order.status === "PENDING_PAYMENT",
    order.status
  )
  check(
    "the total is the product price, taken from the database",
    order.total_minor === 2500 && order.currency === "USD",
    { total: order.total_minor, currency: order.currency }
  )
  check(
    "the order has an opaque public identifier",
    typeof order.public_id === "string" &&
      order.public_id.startsWith("ord_") &&
      order.public_id !== order.id,
    order.public_id
  )

  const items = await db.service(async (client) => {
    const result = await client.query(
      `select title, quantity, unit_price_minor, line_total_minor, currency
       from public.order_items where order_id = $1`,
      [order.id]
    )
    return result.rows as {
      title: string
      quantity: number
      unit_price_minor: number
      line_total_minor: number
    }[]
  })
  check(
    "the line item snapshots the product",
    items.length === 1 &&
      items[0]?.title === "owner Product" &&
      items[0]?.quantity === 1 &&
      items[0]?.unit_price_minor === 2500 &&
      items[0]?.line_total_minor === 2500,
    items
  )

  const history = await db.service(async (client) => {
    const result = await client.query(
      `select from_status::text as from_status, to_status::text as to_status, reason
       from public.order_status_history where order_id = $1`,
      [order.id]
    )
    return result.rows as {
      from_status: string | null
      to_status: string
      reason: string | null
    }[]
  })
  check(
    "the history opens with a system transition",
    history.length === 1 &&
      history[0]?.from_status === null &&
      history[0]?.to_status === "PENDING_PAYMENT",
    history
  )

  const heldUsage = await usage(db, workspaceId, "orders.monthly")
  check(
    "an unpaid order holds a slot rather than consuming it",
    heldUsage?.used === 0 && heldUsage?.reserved === 1,
    heldUsage
  )

  const customers = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, email, email_normalized, name
       from public.customers where workspace_id = $1`,
      [workspaceId]
    )
    return result.rows as {
      id: string
      email: string
      email_normalized: string
    }[]
  })
  check(
    "checkout creates the workspace's customer record",
    customers.length === 1 && customers[0]?.email_normalized === shopperEmail,
    customers
  )

  const sameShopper = await createOrder(db, owner, {
    idempotencyKey: "order-2",
    email: shopperEmail,
  })
  const afterSecond = await db.service(async (client) => {
    const result = await client.query(
      "select id from public.customers where workspace_id = $1",
      [workspaceId]
    )
    return result.rows
  })
  check(
    "a repeat shopper reuses the same customer record",
    sameShopper.ok &&
      sameShopper.value.customer_id === order.customer_id &&
      afterSecond.length === 1,
    {
      count: afterSecond.length,
      same: sameShopper.ok && sameShopper.value.customer_id === order.customer_id,
    }
  )

  // -------------------------------------------------------------------------
  // Idempotency
  // -------------------------------------------------------------------------

  const beforeReplay = await usage(db, workspaceId, "orders.monthly")
  const replay = await createOrder(db, owner, {
    idempotencyKey: "order-1",
    email: shopperEmail,
  })
  check(
    "replaying an idempotency key returns the original order",
    replay.ok && replay.value.id === order.id,
    { first: order.id, replay }
  )
  const afterReplay = await usage(db, workspaceId, "orders.monthly")
  check(
    "a replay does not hold a second slot",
    afterReplay?.reserved === beforeReplay?.reserved,
    { before: beforeReplay, after: afterReplay }
  )

  const firstConcurrent = await createOrder(db, owner, {
    idempotencyKey: "order-race",
    email: shopperEmail,
  })
  const secondConcurrent = await createOrder(db, owner, {
    idempotencyKey: "order-race",
    email: shopperEmail,
  })
  const concurrentIds = new Set(
    [firstConcurrent, secondConcurrent]
      .filter((result) => result.ok)
      .map((result) => (result.ok ? result.value.id : ""))
  )
  check(
    "repeated requests with one key produce one order",
    concurrentIds.size === 1,
    [...concurrentIds]
  )

  // -------------------------------------------------------------------------
  // Refusals
  // -------------------------------------------------------------------------

  await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'DRAFT' where id = $1",
      [outsider.storeId]
    )
  })
  const unpublished = await createOrder(db, outsider, {
    idempotencyKey: "order-draft",
  })
  check(
    "an unpublished store refuses orders",
    !unpublished.ok && unpublished.code === "P0013",
    unpublished
  )
  await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [outsider.storeId]
    )
    await client.query(
      "update public.products set availability = 'SOLD_OUT' where id = $1",
      [outsider.productId]
    )
  })
  const unavailable = await createOrder(db, outsider, {
    idempotencyKey: "order-soldout",
  })
  check(
    "a sold-out product refuses orders",
    !unavailable.ok && unavailable.code === "P0014",
    unavailable
  )
  await db.service(async (client) => {
    await client.query(
      "update public.products set availability = 'AVAILABLE' where id = $1",
      [outsider.productId]
    )
  })

  const badQuantity = await createOrder(db, outsider, {
    quantity: 0,
    idempotencyKey: "order-qty",
  })
  check(
    "a zero quantity is rejected",
    !badQuantity.ok && badQuantity.code === "22023",
    badQuantity
  )

  const noKey = await createOrder(db, outsider, {
    idempotencyKey: null,
  })
  check(
    "an order without an idempotency key is rejected",
    !noKey.ok && noKey.code === "22023",
    noKey
  )

  const badEmail = await createOrder(db, outsider, {
    idempotencyKey: "order-bademail",
    customerData: { email: "not-an-email" },
  })
  check(
    "an invalid email is rejected",
    !badEmail.ok && badEmail.code === "22023",
    badEmail
  )

  const refusedUsage = await usage(db, outsider.workspaceId, "orders.monthly")
  check(
    "refused orders hold no slots",
    refusedUsage?.reserved === 0,
    refusedUsage
  )

  // -------------------------------------------------------------------------
  // A variant price wins over the product price
  // -------------------------------------------------------------------------

  const variant = await db.service(async (client) => {
    const result = await client.query(
      `insert into public.product_variants (workspace_id, product_id, name, price_minor)
       values ($1, $2, 'Large', 9900)
       returning id::text as id`,
      [outsider.workspaceId, outsider.productId]
    )
    return (result.rows[0] as { id: string }).id
  })

  const variantOrder = await createOrder(db, outsider, {
    idempotencyKey: "order-variant",
    variantId: variant,
    email: shopperEmail,
  })
  check(
    "the selected variant's price is what the order records",
    variantOrder.ok &&
      variantOrder.value.total_minor === 9900 &&
      variantOrder.value.subtotal_minor === 9900,
    variantOrder
  )

  const noVariant = await createOrder(db, outsider, {
    idempotencyKey: "order-no-variant",
  })
  check(
    "an order for a product with options must name one",
    !noVariant.ok && noVariant.code === "P0015",
    noVariant
  )

  // -------------------------------------------------------------------------
  // Function access
  // -------------------------------------------------------------------------

  const clientAttempt = await attempt(() =>
    db.user(owner.userId, workspaceId, async (client) => {
      await client.query(
        "select * from public.create_order($1, 1, $2::jsonb, null, $3)",
        [
          owner.storeId,
          JSON.stringify({ email: "attacker@example.com" }),
          "order-client",
        ]
      )
    })
  )
  check(
    "a signed-in client cannot create an order directly",
    !clientAttempt.ok,
    clientAttempt
  )

  const anonAttempt = await attempt(() =>
    db.publicActor(async (client) => {
      await client.query(
        "select * from public.create_order($1, 1, $2::jsonb, null, $3)",
        [
          owner.storeId,
          JSON.stringify({ email: "attacker@example.com" }),
          "order-anon",
        ]
      )
    })
  )
  check(
    "an anonymous caller cannot create an order",
    !anonAttempt.ok,
    anonAttempt
  )

  // -------------------------------------------------------------------------
  // Direct writes are impossible
  // -------------------------------------------------------------------------

  const forgeAttempt = await attempt(() =>
    db.user(owner.userId, workspaceId, async (client) => {
      const result = await client.query(
        "update public.orders set status = 'PAID', paid_at = now() where id = $1",
        [order.id]
      )
      return result.rowCount
    })
  )
  check(
    "a client cannot mark its own order paid",
    !forgeAttempt.ok || forgeAttempt.value === 0,
    forgeAttempt
  )

  const forgedTotal = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "update public.orders set total_minor = 1 where id = $1",
      [order.id]
    )
    return result.rowCount
  })
  check(
    "a client cannot rewrite an order total",
    forgedTotal === 0,
    forgedTotal
  )

  const directInsert = await attempt(() =>
    db.user(owner.userId, workspaceId, async (client) => {
      await client.query(
        `insert into public.orders
           (workspace_id, store_id, status, currency, subtotal_minor, total_minor,
            customer_email, idempotency_key)
         values ($1, $2, 'PAID', 'USD', 0, 0, 'attacker@example.com', 'direct-order')`,
        [workspaceId, owner.storeId]
      )
    })
  )
  check(
    "a client cannot insert an order directly",
    !directInsert.ok,
    directInsert
  )

  // -------------------------------------------------------------------------
  // Payment
  // -------------------------------------------------------------------------

  const attemptResult = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.create_payment_attempt($1, $2, $3, $4, null, null)",
        [order.id, PROVIDER, "attempt-1", "https://bikry.store/return"]
      )
      return result.rows[0] as {
        id: string
        amount_minor: number
        currency: string
      }
    })
  )
  check("a payment attempt can be created", attemptResult.ok, attemptResult)
  if (!attemptResult.ok) return
  const paymentAttempt = attemptResult.value
  check(
    "the attempt's amount is copied from the order",
    paymentAttempt.amount_minor === order.total_minor &&
      paymentAttempt.currency === order.currency,
    paymentAttempt
  )

  const clientAttemptError = await attempt(() =>
    db.user(owner.userId, workspaceId, async (client) => {
      await client.query(
        "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
        [order.id, PROVIDER, "attempt-client"]
      )
    })
  )
  check(
    "a signed-in client cannot create a payment attempt",
    !clientAttemptError.ok,
    clientAttemptError
  )

  const clientApplyError = await attempt(() =>
    db.user(owner.userId, workspaceId, async (client) => {
      await client.query(
        `select * from public.apply_payment_result(
           $1, $2, $3, 'SUCCEEDED', $4, $5, null, '{}'::jsonb, null
         )`,
        [
          PROVIDER,
          "evt-client",
          "ref-client",
          order.total_minor,
          order.currency,
        ]
      )
    })
  )
  check(
    "a signed-in client cannot apply a payment result",
    !clientApplyError.ok,
    clientApplyError
  )

  const reference = "ref-commerce"
  const pending = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select * from public.mark_payment_attempt_pending($1, $2, $3::jsonb)",
        [paymentAttempt.id, reference, JSON.stringify({ checkout: "cs_test" })]
      )
    })
  )
  check("the attempt records the provider reference", pending.ok, pending)

  const mismatch = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_payment_result(
           $1, $2, $3, 'SUCCEEDED', 100, 'USD', 'payment.succeeded', $4::jsonb, null
         )`,
        [
          PROVIDER,
          "evt-mismatch",
          reference,
          JSON.stringify({ id: "evt-mismatch" }),
        ]
      )
      return result.rows[0] as {
        applied: boolean
        rejection_reason: string | null
      }
    })
  )
  check(
    "a callback reporting the wrong amount is rejected",
    mismatch.ok &&
      mismatch.value.applied === false &&
      typeof mismatch.value.rejection_reason === "string",
    mismatch
  )

  const afterMismatch = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, paid_at from public.orders where id = $1",
      [order.id]
    )
    return result.rows[0] as { status: string; paid_at: unknown }
  })
  check(
    "a rejected callback leaves the order unpaid",
    afterMismatch.status === "PENDING_PAYMENT" && afterMismatch.paid_at === null,
    afterMismatch
  )

  const beforePayment = await usage(db, workspaceId, "orders.monthly")
  const applied = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_payment_result(
           $1, $2, $3, 'SUCCEEDED', $4, 'USD', 'payment.succeeded', $5::jsonb, $6
         )`,
        [
          PROVIDER,
          "evt-ok",
          reference,
          order.total_minor,
          JSON.stringify({ id: "evt-ok" }),
          `testsettlement_${reference}`,
        ]
      )
      return result.rows[0] as { applied: boolean; order_status: string }
    })
  )
  check(
    "a verified callback marks the order paid",
    applied.ok &&
      applied.value.applied === true &&
      applied.value.order_status === "PAID",
    applied
  )

  const settledAttempt = await db.service(async (client) => {
    const result = await client.query(
      "select provider_transaction_id from public.payment_attempts where id = $1",
      [paymentAttempt.id]
    )
    return result.rows[0] as { provider_transaction_id: string | null }
  })
  check(
    "the attempt keeps the provider's settlement id for a later refund",
    settledAttempt.provider_transaction_id === `testsettlement_${reference}`,
    settledAttempt
  )

  const paidOrder = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, paid_at from public.orders where id = $1",
      [order.id]
    )
    return result.rows[0] as { status: string; paid_at: unknown }
  })
  check(
    "the order records when it was paid",
    paidOrder.status === "PAID" && paidOrder.paid_at !== null,
    paidOrder
  )

  const committed = await usage(db, workspaceId, "orders.monthly")
  check(
    "paying the order converts the held slot into a used one",
    committed?.used === (beforePayment?.used ?? 0) + 1 &&
      committed?.reserved === (beforePayment?.reserved ?? 0) - 1,
    { before: beforePayment, after: committed }
  )

  const queued = await db.service(async (client) => {
    const result = await client.query(
      `select topic, payload from public.tenant_outbox_events where workspace_id = $1`,
      [workspaceId]
    )
    return result.rows as { topic: string; payload: { orderId?: string } }[]
  })
  check(
    "a paid order queues its side effects instead of doing them inline",
    queued.length === 1 &&
      queued[0]?.topic === "order.paid" &&
      queued[0]?.payload?.orderId === order.id,
    queued
  )

  // -------------------------------------------------------------------------
  // Exactly once
  // -------------------------------------------------------------------------

  const duplicate = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_payment_result(
           $1, $2, $3, 'SUCCEEDED', $4, 'USD', 'payment.succeeded', $5::jsonb, $6
         )`,
        [
          PROVIDER,
          "evt-ok",
          reference,
          order.total_minor,
          JSON.stringify({ id: "evt-ok" }),
          `testsettlement_${reference}`,
        ]
      )
      return result.rows[0] as { applied: boolean; order_status: string }
    })
  )
  check(
    "a redelivered event is recognised and changes nothing",
    duplicate.ok &&
      duplicate.value.applied === false &&
      duplicate.value.order_status === "PAID",
    duplicate
  )

  const secondEvent = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_payment_result(
           $1, $2, $3, 'SUCCEEDED', $4, 'USD', 'payment.succeeded', $5::jsonb, $6
         )`,
        [
          PROVIDER,
          "evt-ok-duplicate",
          reference,
          order.total_minor,
          JSON.stringify({ id: "evt-ok-duplicate" }),
          `testsettlement_${reference}`,
        ]
      )
      return result.rows[0] as { applied: boolean; order_status: string }
    })
  )
  check(
    "a second success event does not pay the order twice",
    secondEvent.ok && secondEvent.value.order_status === "PAID",
    secondEvent
  )

  const afterSecondEvent = await usage(db, workspaceId, "orders.monthly")
  check(
    "a duplicate success does not double-count usage",
    afterSecondEvent?.used === committed?.used &&
      afterSecondEvent?.reserved === committed?.reserved,
    { before: committed, after: afterSecondEvent }
  )

  const outboxAfter = await db.service(async (client) => {
    const result = await client.query(
      "select id from public.tenant_outbox_events where workspace_id = $1",
      [workspaceId]
    )
    return result.rows
  })
  check(
    "a duplicate success does not queue a second event",
    outboxAfter.length === 1,
    outboxAfter.length
  )

  // -------------------------------------------------------------------------
  // Failed attempt recoverable, cancelled attempt ends the order
  // -------------------------------------------------------------------------

  const beforeRetry = await usage(db, workspaceId, "orders.monthly")
  const retryOrderResult = await createOrder(db, owner, {
    idempotencyKey: "order-retry",
    email: shopperEmail,
  })
  if (!retryOrderResult.ok) throw new Error("retry order failed")
  const retryOrder = retryOrderResult.value

  const retryAttemptRow = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
      [retryOrder.id, PROVIDER, "attempt-retry"]
    )
    return result.rows[0] as { id: string }
  })

  await db.service(async (client) => {
    await client.query(
      "select * from public.mark_payment_attempt_pending($1, $2, '{}'::jsonb)",
      [retryAttemptRow.id, "ref-retry"]
    )
    await client.query(
      `select * from public.apply_payment_result(
         $1, $2, $3, 'FAILED', null, null, null, '{}'::jsonb, null
       )`,
      [PROVIDER, "evt-failed", "ref-retry"]
    )
  })
  const afterFailure = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.orders where id = $1",
      [retryOrder.id]
    )
    return result.rows[0] as { status: string }
  })
  check(
    "a declined payment leaves the order open for another attempt",
    afterFailure.status === "PENDING_PAYMENT",
    afterFailure
  )

  const secondAttempt = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
        [retryOrder.id, PROVIDER, "attempt-retry-3"]
      )
      return result.rows[0] as { id: string }
    })
  )
  check(
    "a second attempt is allowed after a failure",
    secondAttempt.ok,
    secondAttempt
  )
  if (secondAttempt.ok) {
    await db.service(async (client) => {
      await client.query(
        "select * from public.mark_payment_attempt_pending($1, $2, '{}'::jsonb)",
        [secondAttempt.value.id, "ref-retry-2"]
      )
      await client.query(
        `select * from public.apply_payment_result(
           $1, $2, $3, 'CANCELLED', null, null, null, '{}'::jsonb, null
         )`,
        [PROVIDER, "evt-cancelled", "ref-retry-2"]
      )
    })
  }
  const afterCancellation = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, cancelled_at from public.orders where id = $1",
      [retryOrder.id]
    )
    return result.rows[0] as { status: string; cancelled_at: unknown }
  })
  check(
    "cancelling the last live attempt ends the order",
    afterCancellation.status === "CANCELLED" &&
      afterCancellation.cancelled_at !== null,
    afterCancellation
  )

  const afterCancelUsage = await usage(db, workspaceId, "orders.monthly")
  check(
    "a cancelled order returns its slot",
    afterCancelUsage?.reserved === beforeRetry?.reserved &&
      afterCancelUsage?.used === beforeRetry?.used,
    { before: beforeRetry, after: afterCancelUsage }
  )

  // -------------------------------------------------------------------------
  // Fulfilment
  // -------------------------------------------------------------------------

  const fulfillment = await attempt(() =>
    db.user(owner.userId, workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.update_order_fulfillment($1, 'PROCESSING', $2)",
        [order.id, "Packed"]
      )
      return result.rows[0] as { status: string }
    })
  )
  check(
    "an order can be moved to processing",
    fulfillment.ok && fulfillment.value.status === "PROCESSING",
    fulfillment
  )

  const fulfillmentHistory = await db.service(async (client) => {
    const result = await client.query(
      `select from_status::text as from_status, to_status::text as to_status,
              reason, changed_by::text as changed_by
       from public.order_status_history
       where order_id = $1 and to_status = 'PROCESSING'`,
      [order.id]
    )
    return result.rows as {
      from_status: string
      to_status: string
      reason: string
      changed_by: string
    }[]
  })
  check(
    "the fulfilment change is attributed to the member who made it",
    fulfillmentHistory.length === 1 &&
      fulfillmentHistory[0]?.from_status === "PAID" &&
      fulfillmentHistory[0]?.reason === "Packed" &&
      fulfillmentHistory[0]?.changed_by === owner.userId,
    fulfillmentHistory
  )

  const reopen = await expectCode(
    () =>
      db.user(owner.userId, workspaceId, async (client) => {
        await client.query(
          "select * from public.update_order_fulfillment($1, 'PAID', null)",
          [order.id]
        )
      }),
    "P0019"
  )
  check("fulfilment cannot set an order back to paid", reopen.ok, reopen.error)

  const skip = await expectCode(
    () =>
      db.user(owner.userId, workspaceId, async (client) => {
        await client.query(
          "select * from public.update_order_fulfillment($1, 'COMPLETED', null)",
          [retryOrder.id]
        )
      }),
    "P0019"
  )
  check("an unpaid order cannot be completed", skip.ok, skip.error)

  const outsiderFulfillment = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select * from public.update_order_fulfillment($1, 'COMPLETED', null)",
          [order.id]
        )
      }),
    "42501"
  )
  check(
    "a non-member cannot advance another workspace's order",
    outsiderFulfillment.ok,
    outsiderFulfillment.error
  )

  const staffUser = await createUser(db, "staff")
  await addMembership(db, {
    workspaceId,
    userId: staffUser.id,
    role: "STAFF",
  })

  const staffFulfillment = await expectCode(
    () =>
      db.user(staffUser.id, workspaceId, async (client) => {
        await client.query(
          "select * from public.update_order_fulfillment($1, 'COMPLETED', null)",
          [order.id]
        )
      }),
    "42501"
  )
  check("STAFF cannot advance an order", staffFulfillment.ok, staffFulfillment.error)

  const staffRead = await db.user(staffUser.id, workspaceId, async (client) => {
    const result = await client.query(
      "select id::text as id, status::text as status from public.orders where id = $1",
      [order.id]
    )
    return result.rows
  })
  check(
    "STAFF can still read the order they are allowed to see",
    staffRead.length === 1,
    staffRead
  )

  // -------------------------------------------------------------------------
  // Refunds
  // -------------------------------------------------------------------------

  const refundResult = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.request_order_refund($1, $2, $3)",
        [order.id, "Damaged in transit", owner.userId]
      )
      return result.rows[0] as {
        id: string
        status: string
        provider_key: string
        provider_reference: string
        provider_transaction_id: string
        amount_minor: number
      }
    })
  )
  check(
    "a paid order can be refunded",
    refundResult.ok && refundResult.value.status === "PENDING",
    refundResult
  )
  if (!refundResult.ok) return
  const refund = refundResult.value

  check(
    "the refund records the payment it reverses",
    refund.provider_key === PROVIDER &&
      refund.provider_reference === reference &&
      refund.provider_transaction_id === `testsettlement_${reference}` &&
      refund.amount_minor === order.total_minor,
    refund
  )

  const awaitingRefund = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.orders where id = $1",
      [order.id]
    )
    return result.rows[0] as { status: string }
  })
  check(
    "requesting a refund holds the order at REFUND_PENDING",
    awaitingRefund.status === "REFUND_PENDING",
    awaitingRefund
  )

  const settled = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.settle_order_refund($1, $2, $3)",
        [refund.id, "testrefund_0001", "REFUNDED"]
      )
      return result.rows[0] as { status: string }
    })
  )
  check(
    "settling a refund marks the order refunded",
    settled.ok && settled.value.status === "REFUNDED",
    settled
  )

  const refundHistory = await db.service(async (client) => {
    const result = await client.query(
      `select from_status::text as from_status, to_status::text as to_status, reason
       from public.order_status_history
       where order_id = $1 and to_status = 'REFUNDED'`,
      [order.id]
    )
    return result.rows as {
      from_status: string
      to_status: string
      reason: string
    }[]
  })
  check(
    "the refund is recorded in the order's history",
    refundHistory.length === 1 &&
      refundHistory[0]?.from_status === "REFUND_PENDING" &&
      (refundHistory[0]?.reason ?? "").includes(PROVIDER),
    refundHistory
  )

  const refundOutbox = await db.service(async (client) => {
    const result = await client.query(
      "select topic from public.tenant_outbox_events where topic = 'order.refunded'"
    )
    return result.rows
  })
  check(
    "a completed refund queues a notification rather than sending one inline",
    refundOutbox.length === 1,
    refundOutbox
  )

  const secondRefund = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select * from public.request_order_refund($1, 'Again', $2)",
        [order.id, owner.userId]
      )
    })
  )
  check(
    "an order cannot be refunded twice",
    !secondRefund.ok,
    secondRefund
  )

  const unpaidOrderResult = await createOrder(db, owner, {
    idempotencyKey: "order-unpaid-refund",
    email: shopperEmail,
  })
  if (!unpaidOrderResult.ok) throw new Error("unpaid order failed")
  const unpaidOrder = unpaidOrderResult.value

  const unpaidRefund = await expectCode(
    () =>
      db.service(async (client) => {
        await client.query(
          "select * from public.request_order_refund($1, 'Never paid', $2)",
          [unpaidOrder.id, owner.userId]
        )
      }),
    "P0021"
  )
  check("an unpaid order cannot be refunded", unpaidRefund.ok, unpaidRefund.error)

  const staffRefund = await expectCode(
    () =>
      db.user(staffUser.id, workspaceId, async (client) => {
        await client.query(
          "select * from public.request_order_refund($1, 'Staff attempt', null)",
          [unpaidOrder.id]
        )
      }),
    "42501"
  )
  check("STAFF cannot refund", staffRefund.ok, staffRefund.error)

  // A failed refund restores the order rather than leaving a paid order stuck.
  const failedRefundOrderResult = await createOrder(db, owner, {
    idempotencyKey: "order-failed-refund",
    email: shopperEmail,
  })
  if (!failedRefundOrderResult.ok) throw new Error("failed refund order")
  const failedRefundOrder = failedRefundOrderResult.value
  const failedAttempt = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
      [failedRefundOrder.id, PROVIDER, "attempt-failed-refund"]
    )
    return result.rows[0] as { id: string }
  })
  await db.service(async (client) => {
    await client.query(
      "select * from public.mark_payment_attempt_pending($1, $2, '{}'::jsonb)",
      [failedAttempt.id, "ref-failed-refund"]
    )
    await client.query(
      `select * from public.apply_payment_result(
         $1, 'evt-failed-refund', 'ref-failed-refund', 'SUCCEEDED', $2, $3,
         'payment.succeeded', '{}'::jsonb, $4
       )`,
      [
        PROVIDER,
        failedRefundOrder.total_minor,
        failedRefundOrder.currency,
        "testsettlement_failed_refund",
      ]
    )
  })

  const refundToFail = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.request_order_refund($1, 'Provider will refuse', $2)",
      [failedRefundOrder.id, owner.userId]
    )
    return result.rows[0] as { id: string }
  })
  const restored = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.settle_order_refund($1, null, 'FAILED', $2)",
        [refundToFail.id, "The provider refused"]
      )
      return result.rows[0] as { status: string }
    })
  )
  check(
    "a failed refund returns the order to the status it had",
    restored.ok && restored.value.status === "PAID",
    restored
  )

  const replayed = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.settle_order_refund($1, 'testrefund_0001', 'FAILED', 'late duplicate')",
        [refund.id]
      )
      return result.rows[0] as { status: string }
    })
  )
  check(
    "a duplicate settlement cannot un-refund an order",
    replayed.ok && replayed.value.status === "REFUNDED",
    replayed
  )

  // -------------------------------------------------------------------------
  // The outbox has a consumer
  // -------------------------------------------------------------------------

  const claimed = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.claim_outbox_events(10)"
      )
      return result.rows as {
        id: string
        status: string
        last_error: string | null
        delivered_at: unknown
      }[]
    })
  )
  check(
    "the outbox hands out its pending events",
    claimed.ok && claimed.value.length >= 1,
    claimed
  )
  if (!claimed.ok) return

  check(
    "a claimed event is marked in flight",
    claimed.value.every((event) => event.status === "PROCESSING"),
    claimed.value.map((event) => event.status)
  )

  const secondClaim = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.claim_outbox_events(10)"
    )
    return result.rows as { id: string }[]
  })
  const claimedIds = new Set(claimed.value.map((event) => event.id))
  check(
    "an event already in flight is not handed out again",
    secondClaim.every((event) => !claimedIds.has(event.id)),
    secondClaim.length
  )

  const deliveredResult = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.settle_outbox_event($1, true, null)",
        [claimed.value[0]!.id]
      )
      return result.rows[0] as {
        id: string
        status: string
        delivered_at: unknown
      }
    })
  )
  check(
    "settling marks an event delivered",
    deliveredResult.ok &&
      deliveredResult.value.status === "DELIVERED" &&
      deliveredResult.value.delivered_at !== null,
    deliveredResult
  )

  const fresh = await db.service(async (client) => {
    const result = await client.query(
      `insert into public.tenant_outbox_events
         (workspace_id, store_id, topic, payload, idempotency_key)
       values ($1, $2, 'order.paid', $3::jsonb, 'outbox-retry')
       returning id::text as id`,
      [
        workspaceId,
        owner.storeId,
        JSON.stringify({ orderId: order.id, amountMinor: 100, currency: "USD" }),
      ]
    )
    return (result.rows[0] as { id: string }).id
  })

  const failing = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.claim_outbox_events(10)"
    )
    return (result.rows as { id: string }[]).find((event) => event.id === fresh)
  })
  const retried = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.settle_outbox_event($1, false, $2)",
        [failing?.id ?? "", "the provider was down"]
      )
      return result.rows[0] as {
        status: string
        last_error: string | null
      }
    })
  )
  check(
    "a failed delivery returns to the queue with the error attached",
    retried.ok &&
      retried.value.status === "PENDING" &&
      retried.value.last_error !== null,
    retried
  )

  // -------------------------------------------------------------------------
  // Customer notes
  // -------------------------------------------------------------------------

  const notesCustomer = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id from public.customers where workspace_id = $1 limit 1",
      [workspaceId]
    )
    return (result.rows[0] as { id: string }).id
  })

  const staffNotes = await db.user(staffUser.id, workspaceId, async (client) => {
    const result = await client.query(
      "update public.customers set notes = 'written by staff' where id = $1",
      [notesCustomer]
    )
    return result.rowCount
  })
  check("STAFF cannot edit customer notes", staffNotes === 0, staffNotes)

  const ownerNotes = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "update public.customers set notes = 'Prefers email contact.' where id = $1 returning id",
      [notesCustomer]
    )
    return result.rowCount
  })
  check("an owner can edit customer notes", ownerNotes === 1, ownerNotes)

  // -------------------------------------------------------------------------
  // Tenant isolation
  // -------------------------------------------------------------------------

  const stolenOrder = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id, total_minor from public.orders where id = $1",
      [order.id]
    )
    return result.rows
  })
  check(
    "a non-member cannot read another workspace's order",
    stolenOrder.length === 0,
    stolenOrder
  )

  const stolenItems = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.order_items where order_id = $1",
      [order.id]
    )
    return result.rows
  })
  check(
    "a non-member cannot read another workspace's line items",
    stolenItems.length === 0,
    stolenItems
  )

  const stolenHistory = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.order_status_history where order_id = $1",
      [order.id]
    )
    return result.rows
  })
  check(
    "a non-member cannot read another workspace's order history",
    stolenHistory.length === 0,
    stolenHistory
  )

  const stolenCustomers = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id, email from public.customers where workspace_id = $1",
      [workspaceId]
    )
    return result.rows
  })
  check(
    "a non-member cannot read another workspace's customers",
    stolenCustomers.length === 0,
    stolenCustomers
  )

  const stolenAttempts = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id, provider_reference from public.payment_attempts where order_id = $1",
      [order.id]
    )
    return result.rows
  })
  check(
    "a non-member cannot read another workspace's payment attempts",
    stolenAttempts.length === 0,
    stolenAttempts
  )

  const ownEvents = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.payment_events where workspace_id = $1",
      [workspaceId]
    )
    return result.rows
  })
  check(
    "even the owning workspace cannot read raw provider payloads",
    ownEvents.length === 0,
    ownEvents
  )

  const ownOrders = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.orders where workspace_id = $1",
      [workspaceId]
    )
    return result.rows
  })
  check(
    "a member can still read their own orders",
    ownOrders.length >= 2,
    ownOrders.length
  )

  // -------------------------------------------------------------------------
  // The customer list is per workspace, not global
  // -------------------------------------------------------------------------

  const sharedEmail = "shared-commerce@example.com"
  const sharedOwner = await createOrder(db, owner, {
    idempotencyKey: "order-shared-a",
    email: sharedEmail,
  })
  const sharedOutsider = await createOrder(db, outsider, {
    idempotencyKey: "order-shared-b",
    email: sharedEmail,
    variantId: variant,
  })
  const ownerCustomer = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id from public.customers where workspace_id = $1 and email_normalized = $2",
      [workspaceId, sharedEmail]
    )
    return result.rows[0] as { id: string } | undefined
  })
  const outsiderCustomer = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id from public.customers where workspace_id = $1 and email_normalized = $2",
      [outsider.workspaceId, sharedEmail]
    )
    return result.rows[0] as { id: string } | undefined
  })
  check(
    "the same shopper is a separate customer in each workspace",
    sharedOwner.ok &&
      sharedOutsider.ok &&
      ownerCustomer !== undefined &&
      outsiderCustomer !== undefined &&
      ownerCustomer.id !== outsiderCustomer.id,
    { sharedOwner, sharedOutsider, ownerCustomer, outsiderCustomer }
  )

  // -------------------------------------------------------------------------
  // The monthly order limit
  // -------------------------------------------------------------------------

  const limitedFixture = outsider
  const limited = limitedFixture.workspaceId
  const limitStore = await db.service(async (client) => {
    const result = await client.query(
      `insert into public.stores
         (workspace_id, name, subdomain, created_by, status)
       values ($1, 'Limit Store', 'limit-shop', $2, 'PUBLISHED')
       returning id::text as id`,
      [limited, limitedFixture.userId]
    )
    return (result.rows[0] as { id: string }).id
  })
  await db.service(async (client) => {
    await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability)
       values ($1, $2, 'Limit Product', 1000, 'USD', 'AVAILABLE')`,
      [limited, limitStore]
    )
  })

  const beforeLimit = await usage(db, limited, "orders.monthly")
  const firstLimitOrder = await createOrder(db, limitedFixture, {
    idempotencyKey: "order-limit-a",
    storeId: limitStore,
  })
  check(
    "the first order against a fresh counter succeeds",
    firstLimitOrder.ok,
    firstLimitOrder
  )

  const afterLimitOrder = await usage(db, limited, "orders.monthly")
  check(
    "a live order holds exactly one slot",
    afterLimitOrder?.used === beforeLimit?.used &&
      afterLimitOrder?.reserved === (beforeLimit?.reserved ?? 0) + 1,
    { before: beforeLimit, after: afterLimitOrder }
  )

  const planVersionId = await db.scalar<string>(
    "select plan_version_id::text from public.subscriptions where workspace_id = $1",
    [limited]
  )
  const originalLimitRaw = await db.scalar<string>(
    "select value::text from public.plan_entitlements where plan_version_id = $1 and feature_key = 'orders.monthly'",
    [planVersionId]
  )
  const originalLimit = originalLimitRaw ? Number(originalLimitRaw) : 50

  await db.service(async (client) => {
    await client.query(
      "update public.plan_entitlements set value = '1'::jsonb where plan_version_id = $1 and feature_key = 'orders.monthly'",
      [planVersionId]
    )
  })

  const overLimitOrder = await createOrder(db, limitedFixture, {
    idempotencyKey: "order-limit-b",
    storeId: limitStore,
  })
  check(
    "an order past the monthly limit is still accepted",
    overLimitOrder.ok,
    overLimitOrder
  )
  check(
    "the order records where it sits in the period",
    overLimitOrder.ok &&
      typeof overLimitOrder.value.order_sequence === "number" &&
      overLimitOrder.value.order_sequence > 1 &&
      overLimitOrder.value.period_start !== null,
    overLimitOrder.ok
      ? {
          sequence: overLimitOrder.value.order_sequence,
          period: overLimitOrder.value.period_start,
        }
      : null
  )

  const memberSees = await db.user(limitedFixture.userId, limited, async (client) => {
    const result = await client.query(
      "select id::text as id, order_sequence from public.orders where workspace_id = $1",
      [limited]
    )
    return result.rows as { id: string; order_sequence: number }[]
  })
  const visibleCount = memberSees.length
  check(
    "a withheld order is invisible to the merchant",
    overLimitOrder.ok &&
      !memberSees.some((row) => row.id === overLimitOrder.value.id) &&
      memberSees.every((row) => (row.order_sequence ?? 0) <= 1),
    { rows: memberSees, withheldId: overLimitOrder.ok ? overLimitOrder.value.id : null }
  )

  const withheldFlag = overLimitOrder.ok
    ? await db.user(limitedFixture.userId, limited, async (client) => {
        const result = await client.query(
          "select public.is_order_withheld($1) as value",
          [overLimitOrder.value.id]
        )
        return (result.rows[0] as { value: boolean }).value
      })
    : false
  check(
    "the order can be identified as withheld rather than missing",
    withheldFlag === true,
    withheldFlag
  )

  const limitedSummary = await db.user(
    limitedFixture.userId,
    limited,
    async (client) => {
      const result = await client.query(
        "select * from public.workspace_commerce_summary($1)",
        [limited]
      )
      return result.rows[0] as {
        orders_total: number
        orders_withheld: number
      }
    }
  )
  check(
    "the merchant is told there is something to upgrade for",
    (limitedSummary?.orders_withheld ?? 0) >= 1 &&
      limitedSummary.orders_total ===
        visibleCount + (limitedSummary.orders_withheld ?? 0),
    { summary: limitedSummary, visibleCount }
  )

  const afterLimitAccept = await usage(db, limited, "orders.monthly")
  check(
    "the withheld order still consumed a slot, over the limit",
    afterLimitAccept?.reserved === (afterLimitOrder?.reserved ?? 0) + 1,
    { before: afterLimitOrder, after: afterLimitAccept }
  )

  await db.service(async (client) => {
    await client.query(
      "update public.plan_entitlements set value = '5'::jsonb where plan_version_id = $1 and feature_key = 'orders.monthly'",
      [planVersionId]
    )
  })
  const afterUpgrade = await db.user(limitedFixture.userId, limited, async (client) => {
    const result = await client.query(
      "select id::text as id from public.orders where workspace_id = $1",
      [limited]
    )
    return result.rows as { id: string }[]
  })
  const upgradedSummary = await db.user(
    limitedFixture.userId,
    limited,
    async (client) => {
      const result = await client.query(
        "select * from public.workspace_commerce_summary($1)",
        [limited]
      )
      return result.rows[0] as { orders_withheld: number }
    }
  )
  check(
    "raising the plan's limit reveals the order immediately",
    overLimitOrder.ok &&
      afterUpgrade.some((row) => row.id === overLimitOrder.value.id) &&
      upgradedSummary?.orders_withheld === 0 &&
      afterUpgrade.length > visibleCount,
    {
      visible: afterUpgrade.length,
      withheldNow: upgradedSummary?.orders_withheld,
    }
  )

  await db.service(async (client) => {
    await client.query(
      "update public.plan_entitlements set value = $1::jsonb where plan_version_id = $2 and feature_key = 'orders.monthly'",
      [JSON.stringify(originalLimit), planVersionId]
    )
  })
  const restoredLimitRaw = await db.scalar<string>(
    "select value::text from public.plan_entitlements where plan_version_id = $1 and feature_key = 'orders.monthly'",
    [planVersionId]
  )
  check(
    "the plan's limit is put back for whatever runs next",
    Number(restoredLimitRaw) === originalLimit,
    { restored: restoredLimitRaw, original: originalLimit }
  )

  // -------------------------------------------------------------------------
  // Abandoned orders give their slot back
  // -------------------------------------------------------------------------

  const abandonStore = await db.service(async (client) => {
    const result = await client.query(
      `insert into public.stores
         (workspace_id, name, subdomain, created_by, status)
       values ($1, 'Abandon Store', 'abandon-shop', $2, 'PUBLISHED')
       returning id::text as id`,
      [abandonOwner.workspaceId, abandonOwner.userId]
    )
    return (result.rows[0] as { id: string }).id
  })
  await db.service(async (client) => {
    await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability)
       values ($1, $2, 'Abandon Product', 1000, 'USD', 'AVAILABLE')`,
      [abandonOwner.workspaceId, abandonStore]
    )
  })
  const abandonedFixture: Fixture = { ...abandonOwner, storeId: abandonStore }

  const staleOrderResult = await createOrder(db, abandonedFixture, {
    idempotencyKey: "order-stale",
  })
  if (!staleOrderResult.ok) throw new Error("stale order failed")
  const staleOrder = staleOrderResult.value

  const held = await usage(db, abandonedFixture.workspaceId, "orders.monthly")
  check(
    "an unpaid order holds a slot",
    held?.used === 0 && held?.reserved === 1,
    held
  )

  await db.service(async (client) => {
    await client.query(
      "update public.orders set created_at = now() - interval '48 hours' where id = $1",
      [staleOrder.id]
    )
  })
  const sweep = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.expire_abandoned_orders() as cancelled"
      )
      return Number((result.rows[0] as { cancelled: number }).cancelled)
    })
  )
  check(
    "the sweep cancels an abandoned order",
    sweep.ok && sweep.value === 1,
    sweep
  )

  const afterSweep = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, cancelled_at from public.orders where id = $1",
      [staleOrder.id]
    )
    return result.rows[0] as { status: string; cancelled_at: unknown }
  })
  check(
    "the abandoned order is cancelled and stamped",
    afterSweep.status === "CANCELLED" && afterSweep.cancelled_at !== null,
    afterSweep
  )

  const released = await usage(db, abandonedFixture.workspaceId, "orders.monthly")
  check(
    "the sweep returns the slot",
    released?.reserved === 0 && released.used === 0,
    released
  )

  const sweptAttempts = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.payment_attempts where order_id = $1",
      [staleOrder.id]
    )
    return result.rows as { status: string }[]
  })
  check(
    "its payment attempts are closed as expired",
    sweptAttempts.every((row) => row.status === "EXPIRED"),
    sweptAttempts
  )

  const secondStaleResult = await createOrder(db, abandonedFixture, {
    idempotencyKey: "order-stale-2",
  })
  if (!secondStaleResult.ok) throw new Error("second stale order failed")
  await db.service(async (client) => {
    await client.query(
      "update public.orders set created_at = now() - interval '48 hours' where id = $1",
      [secondStaleResult.value.id]
    )
    const counter = await client.query(
      `select id::text as id from public.usage_counters
       where workspace_id = $1 and resource_key = 'orders.monthly'
         and period_end >= now()`,
      [abandonedFixture.workspaceId]
    )
    await client.query(
      "update public.usage_counters set hard_limit = 1 where id = $1",
      [(counter.rows[0] as { id: string }).id]
    )
  })

  const rescued = await createOrder(db, abandonedFixture, {
    idempotencyKey: "order-rescued",
  })
  check(
    "an order is accepted once a stale hold is reclaimed",
    rescued.ok,
    rescued
  )

  const afterRescue = await usage(db, abandonedFixture.workspaceId, "orders.monthly")
  check(
    "the reclaimed slot is the one the new order holds",
    afterRescue?.used === 0 && afterRescue.reserved === 1,
    afterRescue
  )

  finish("commerce")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
