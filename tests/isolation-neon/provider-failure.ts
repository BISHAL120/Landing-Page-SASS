/**
 * Provider-failure drills — Neon/PGlite port of tests/drills/provider-failure.ts.
 *
 * Real SQL + the real conversion delivery loop run against PGlite; fetch is
 * stubbed for graph.facebook.com so no drill leaves the VM.
 */
import { encryptConversionToken } from "../../lib/conversions/crypto.ts"
import { deliverPendingConversionsWith } from "../../lib/conversions/deliver.ts"
import {
  asQueryClient,
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  grantEntitlement,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()
const PROVIDER = "test_gateway"
const OLDEST = "2000-01-01T00:00:00.000Z"

function failHost(pattern: RegExp): () => void {
  const original = globalThis.fetch.bind(globalThis)
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    if (!pattern.test(url)) {
      return original(input, init)
    }
    return new Response(
      JSON.stringify({ error: { message: "provider is down" } }),
      { status: 500, headers: { "content-type": "application/json" } }
    )
  }) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

type Fixture = {
  userId: string
  workspaceId: string
  storeId: string
}

async function newOrder(db: IsolationDb, fixture: Fixture, key: string) {
  return db.service(async (client) => {
    const orderResult = await client.query(
      "select * from public.create_order($1, 1, $2::jsonb, null, $3)",
      [
        fixture.storeId,
        JSON.stringify({
          email: `drill-${key}@example.com`,
          name: "Drill Shopper",
          phone: "+8801700000000",
          consent: { marketing: true },
        }),
        `drill-${key}`,
      ]
    )
    const order = orderResult.rows[0] as {
      id: string
      total_minor: number
      currency: string
    }
    const attemptResult = await client.query(
      "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
      [order.id, PROVIDER, `drill-attempt-${key}`]
    )
    const paymentAttempt = attemptResult.rows[0] as { id: string }
    const reference = `drill-ref-${key}`
    const pending = await client.query(
      "select * from public.mark_payment_attempt_pending($1, $2, '{}'::jsonb)",
      [paymentAttempt.id, reference]
    )
    if (pending.rows.length === 0) {
      throw new Error("could not record the reference")
    }
    return { order, attempt: paymentAttempt, reference }
  })
}

async function applyPayment(
  db: IsolationDb,
  input: {
    eventId: string
    reference: string
    outcome: string
    amountMinor: number | null
    currency: string | null
  }
) {
  return db.service(async (client) => {
    const result = await client.query(
      `select * from public.apply_payment_result(
         $1, $2, $3, $4, $5, $6, null, '{}'::jsonb, null
       )`,
      [
        PROVIDER,
        input.eventId,
        input.reference,
        input.outcome,
        input.amountMinor,
        input.currency,
      ]
    )
    return result.rows[0] as {
      applied: boolean
      rejection_reason: string | null
    }
  })
}

async function statusOf(db: IsolationDb, orderId: string) {
  return db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, paid_at from public.orders where id = $1",
      [orderId]
    )
    return result.rows[0] as { status: string; paid_at: unknown }
  })
}

withIsolationDb(async (db) => {
  process.env.CONVERSION_TOKEN_KEY =
    process.env.CONVERSION_TOKEN_KEY || Buffer.alloc(32, 3).toString("base64")

  const owner = await seedUser(db, {
    email: "drill-owner@example.com",
    fullName: "Owner Driller",
  })
  const workspace = await createWorkspaceFor(db, {
    userId: owner.id,
    name: "Drill Workspace",
    slug: "drill-workspace",
  })
  const store = await createStoreFor(db, {
    userId: owner.id,
    workspaceId: workspace.id,
    name: "Drill Store",
    subdomain: "drill-store",
    currency: "BDT",
  })
  const fixture: Fixture = {
    userId: owner.id,
    workspaceId: workspace.id,
    storeId: store.id,
  }

  await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [store.id]
    )
    await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability)
       values ($1, $2, 'Drill Product', 2500, 'BDT', 'AVAILABLE')`,
      [workspace.id, store.id]
    )
  })

  await grantEntitlement(db, {
    workspaceId: workspace.id,
    featureKey: "integrations.meta_conversion",
    value: true,
    reason: "drill grant",
  })

  const sealed = await encryptConversionToken("drill-secret-token")
  const saved = await attempt(() =>
    db.user(owner.id, workspace.id, async (client) => {
      await client.query(
        `select public.save_store_conversion_integration(
           $1, $2, null, true, true, $3, $4
         )`,
        [store.id, "1234567890", sealed.ciphertext, sealed.hint]
      )
    })
  )
  if (!saved.ok) throw new Error(`could not configure tracking: ${saved.message}`)

  // -------------------------------------------------------------------------
  // Drill 1: a replayed callback pays an order once
  // -------------------------------------------------------------------------

  const first = await newOrder(db, fixture, "replay")
  const applied = await applyPayment(db, {
    eventId: "drill-evt-replay",
    reference: first.reference,
    outcome: "SUCCEEDED",
    amountMinor: first.order.total_minor,
    currency: first.order.currency,
  })
  const replayed = await applyPayment(db, {
    eventId: "drill-evt-replay",
    reference: first.reference,
    outcome: "SUCCEEDED",
    amountMinor: first.order.total_minor,
    currency: first.order.currency,
  })
  const eventRows = await db.service(async (client) => {
    const result = await client.query(
      "select id from public.payment_events where provider_event_id = 'drill-evt-replay'"
    )
    return result.rows
  })
  check(
    "a replayed provider callback pays the order once",
    applied.applied === true &&
      replayed.applied === false &&
      eventRows.length === 1,
    { applied, replayed, events: eventRows.length }
  )

  const paid = await statusOf(db, first.order.id)
  check(
    "the order is paid and keeps its payment time",
    paid.status === "PAID" && paid.paid_at !== null,
    paid
  )

  // -------------------------------------------------------------------------
  // Drill 2: a declined payment does not pay the order
  // -------------------------------------------------------------------------

  const declined = await newOrder(db, fixture, "declined")
  await applyPayment(db, {
    eventId: "drill-evt-declined",
    reference: declined.reference,
    outcome: "FAILED",
    amountMinor: declined.order.total_minor,
    currency: declined.order.currency,
  })
  const afterDecline = await statusOf(db, declined.order.id)
  check(
    "a declined payment leaves the order awaiting payment",
    afterDecline.status === "PENDING_PAYMENT" && afterDecline.paid_at === null,
    afterDecline
  )

  // -------------------------------------------------------------------------
  // Drill 3: a provider reporting the wrong amount is refused
  // -------------------------------------------------------------------------

  const mismatch = await newOrder(db, fixture, "mismatch")
  const refused = await applyPayment(db, {
    eventId: "drill-evt-mismatch",
    reference: mismatch.reference,
    outcome: "SUCCEEDED",
    amountMinor: 250,
    currency: mismatch.order.currency,
  })
  const afterMismatch = await statusOf(db, mismatch.order.id)
  check(
    "a mismatched amount is refused and the order is not paid",
    refused.applied === false &&
      typeof refused.rejection_reason === "string" &&
      afterMismatch.status === "PENDING_PAYMENT",
    { refused, order: afterMismatch }
  )

  // -------------------------------------------------------------------------
  // Drill 4: a conversion delivery under an outage
  // -------------------------------------------------------------------------

  const deliveryRows = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, status::text as status, attempts, last_error from public.conversion_deliveries where store_id = $1",
      [fixture.storeId]
    )
    return result.rows as {
      id: string
      status: string
      attempts: number
      last_error: string | null
    }[]
  })
  check(
    "the paid order queued a conversion delivery",
    deliveryRows.some((row) => row.status === "PENDING"),
    deliveryRows
  )
  const deliveryId = deliveryRows[0]?.id ?? ""

  const restore = failHost(/graph\.facebook\.com/)
  let outage
  try {
    outage = await db.service((client) =>
      deliverPendingConversionsWith(asQueryClient(client))
    )
  } finally {
    // Keep the outage active for the retry loop below; restored after it.
  }

  const afterOutage = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, attempts, last_error from public.conversion_deliveries where id = $1",
      [deliveryId]
    )
    return result.rows[0] as {
      status: string
      attempts: number
      last_error: string | null
    }
  })
  check(
    "an outage leaves the delivery pending with the provider's error",
    outage.failed >= 1 &&
      afterOutage.status === "PENDING" &&
      afterOutage.attempts >= 1 &&
      typeof afterOutage.last_error === "string",
    { summary: outage, delivery: afterOutage }
  )

  try {
    for (let attemptIndex = 0; attemptIndex < 6; attemptIndex += 1) {
      await db.service(async (client) => {
        await client.query(
          "update public.conversion_deliveries set next_attempt_at = now() - interval '1 second' where id = $1",
          [deliveryId]
        )
        await deliverPendingConversionsWith(asQueryClient(client))
      })
    }
  } finally {
    restore()
  }

  const deadLettered = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.conversion_deliveries where id = $1",
      [deliveryId]
    )
    return result.rows[0] as { status: string }
  })
  check(
    "a delivery that cannot be sent is dead-lettered, not retried forever",
    deadLettered.status === "FAILED",
    deadLettered
  )

  const merchantRequeue = await expectCode(
    () =>
      db.user(owner.id, workspace.id, async (client) => {
        await client.query(
          "select public.requeue_conversion_delivery($1, $2)",
          [deliveryId, "please"]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot requeue a dead-lettered delivery",
    merchantRequeue.ok,
    merchantRequeue.error
  )

  const operator = await seedUser(db, {
    email: "drill-operator@example.com",
    fullName: "Operator Driller",
  })
  await grantPlatformAdmin(db, operator.id, operator.email, "drill")

  const requeue = await attempt(() =>
    db.user(operator.id, undefined, async (client) => {
      await client.query(
        "select public.requeue_conversion_delivery($1, $2)",
        [deliveryId, "provider recovered"]
      )
    })
  )
  const requeued = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, attempts from public.conversion_deliveries where id = $1",
      [deliveryId]
    )
    return result.rows[0] as { status: string; attempts: number }
  })
  check(
    "an operator can requeue it with a fresh budget",
    requeue.ok && requeued.status === "PENDING" && requeued.attempts === 0,
    { requeue, requeued }
  )

  // -------------------------------------------------------------------------
  // Drill 5: the outbox retries and then dead-letters
  // -------------------------------------------------------------------------

  const outboxId = await db.service(async (client) => {
    const result = await client.query(
      `insert into public.tenant_outbox_events
         (workspace_id, topic, payload, idempotency_key, available_at)
       values ($1, 'order.paid', $2::jsonb, 'drill-outbox', $3)
       returning id::text as id`,
      [
        fixture.workspaceId,
        JSON.stringify({ orderId: first.order.id }),
        OLDEST,
      ]
    )
    return (result.rows[0] as { id: string }).id
  })

  for (let attemptIndex = 0; attemptIndex < 6; attemptIndex += 1) {
    await db.service(async (client) => {
      await client.query(
        "update public.tenant_outbox_events set available_at = $1 where id = $2",
        [OLDEST, outboxId]
      )
      const claimed = await client.query(
        "select * from public.claim_outbox_events(100)"
      )
      const claimedIds = (claimed.rows as { id: string }[]).map((row) => row.id)
      if (claimedIds.includes(outboxId)) {
        await client.query(
          "select * from public.settle_outbox_event($1, false, $2)",
          [outboxId, "email provider unreachable"]
        )
      }
    })
  }

  const outboxAfter = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, attempts, last_error
       from public.tenant_outbox_events where id = $1`,
      [outboxId]
    )
    return result.rows[0] as {
      status: string
      attempts: number
      last_error: string | null
    }
  })
  check(
    "an undeliverable notification is dead-lettered at the ceiling",
    outboxAfter.status === "DEAD_LETTER" &&
      outboxAfter.attempts === 5 &&
      outboxAfter.last_error === "email provider unreachable",
    outboxAfter
  )

  finish("provider-failure")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
