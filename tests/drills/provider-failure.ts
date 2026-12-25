/**
 * Provider-failure drills (requirement 32, phase 6).
 *
 * Each drill breaks a provider in the way it actually breaks - a replay, a
 * decline, a wrong amount, an outage - and asserts the platform degrades safely:
 * money is never marked paid without a verified result, a delivery that cannot
 * be sent is retried and then set aside for an operator, and nothing is lost.
 *
 * The `fetch` stub is what stands in for the outside world, so no drill reaches
 * a real gateway or Meta.
 *
 *   pnpm legacy:drills
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { encryptConversionToken } from "../../lib/conversions/crypto.ts"
import { deliverPendingConversionsWith } from "../../lib/conversions/deliver.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "drill-test-password-1234"
const PROVIDER = "test_gateway"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
}

async function createUser(name: string) {
  const email = `drill-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Driller` },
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

  return { userId: created.user.id, email, client }
}

async function createFixture(): Promise<Fixture> {
  const owner = await createUser("owner")
  const subdomain = `drill-${RUN_ID}`

  const { data: workspace, error: workspaceError } = await owner.client.rpc(
    "create_workspace",
    { workspace_name: "Drill Workspace", workspace_slug: `drill-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create the workspace: ${workspaceError?.message}`)
  }

  const { data: store, error: storeError } = await owner.client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: "Drill Store",
    store_subdomain: subdomain,
  })

  if (storeError || !store) {
    throw new Error(`could not create the store: ${storeError?.message}`)
  }

  await admin.from("stores").update({ status: "PUBLISHED" }).eq("id", store.id)
  await admin.from("products").insert({
    workspace_id: workspace.id,
    store_id: store.id,
    title: "Drill Product",
    price_minor: 2500,
    currency: "BDT",
    availability: "AVAILABLE",
  })

  return {
    userId: owner.userId,
    client: owner.client,
    workspaceId: workspace.id,
    storeId: store.id,
  }
}

/**
 * Makes one host fail, as it does during an outage.
 *
 * Scoped to a host on purpose: a blanket stub would also break the Supabase
 * client, which uses the same global `fetch`, and the drill would then be
 * testing its own stub rather than the delivery path.
 */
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

async function newOrder(fixture: Fixture, key: string) {
  const { data: order } = await admin.rpc("create_order", {
    target_store_id: fixture.storeId,
    order_quantity: 1,
    customer_data: {
      email: `drill-${key}-${RUN_ID}@example.com`,
      name: "Drill Shopper",
      phone: "+8801700000000",
      consent: { marketing: true },
    },
    target_variant_id: null,
    idempotency_key: `drill-${key}-${RUN_ID}`,
  })

  const { data: attempt } = await admin.rpc("create_payment_attempt", {
    target_order_id: order?.id,
    payment_provider_key: PROVIDER,
    attempt_idempotency_key: `drill-attempt-${key}-${RUN_ID}`,
  })

  // The reference the provider assigns, recorded the way the checkout records it
  // once the gateway has answered. A callback cannot be matched without it.
  const reference = `drill-ref-${key}-${RUN_ID}`

  const pending = await admin.rpc("mark_payment_attempt_pending", {
    target_attempt_id: attempt?.id,
    attempt_provider_reference: reference,
  })

  if (pending.error) {
    throw new Error(`could not record the reference: ${pending.error.message}`)
  }

  return { order, attempt, reference }
}

function statusOf(orderId: string | undefined) {
  return admin
    .from("orders")
    .select("status, paid_at")
    .eq("id", orderId ?? "")
    .single()
}

async function main() {
  console.log(`Provider failure drills (${config.target})\n`)

  let fixture: Fixture | undefined
  let operatorId: string | undefined

  try {
    fixture = await createFixture()

    // Tracking is configured before any payment, because a delivery is queued
    // only when the integration is already enabled at the moment the order is
    // paid.
    await admin.from("entitlement_grants").insert({
      workspace_id: fixture.workspaceId,
      feature_key: "integrations.meta_conversion",
      value: true,
      reason: "drill grant",
    })

    process.env.CONVERSION_TOKEN_KEY =
      process.env.CONVERSION_TOKEN_KEY || Buffer.alloc(32, 3).toString("base64")

    const sealed = await encryptConversionToken("drill-secret-token")

    const saved = await fixture.client.rpc("save_store_conversion_integration", {
      target_store_id: fixture.storeId,
      p_pixel_id: "1234567890",
      p_test_event_code: null,
      p_enabled: true,
      p_replace_token: true,
      p_token_ciphertext: sealed.ciphertext,
      p_token_hint: sealed.hint,
    })

    if (saved.error) {
      throw new Error(`could not configure tracking: ${saved.error.message}`)
    }

    // -----------------------------------------------------------------------
    // Drill 1: a replayed callback pays an order once
    // -----------------------------------------------------------------------

    const first = await newOrder(fixture, "replay")

    const applied = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `drill-evt-replay-${RUN_ID}`,
      reported_reference: first.reference,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: first.order?.total_minor,
      reported_currency: first.order?.currency,
    })

    const replayed = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `drill-evt-replay-${RUN_ID}`,
      reported_reference: first.reference,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: first.order?.total_minor,
      reported_currency: first.order?.currency,
    })

    const { data: eventRows } = await admin
      .from("payment_events")
      .select("id")
      .eq("provider_event_id", `drill-evt-replay-${RUN_ID}`)

    check(
      "a replayed provider callback pays the order once",
      applied.data?.[0]?.applied === true &&
        replayed.data?.[0]?.applied === false &&
        (eventRows ?? []).length === 1,
      { first: applied.data?.[0], replay: replayed.data?.[0], events: eventRows?.length }
    )

    const paid = await statusOf(first.order?.id)

    check(
      "the order is paid and keeps its payment time",
      paid.data?.status === "PAID" && paid.data?.paid_at !== null,
      paid.data
    )

    // -----------------------------------------------------------------------
    // Drill 2: a declined payment does not pay the order
    // -----------------------------------------------------------------------

    const declined = await newOrder(fixture, "declined")

    await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `drill-evt-declined-${RUN_ID}`,
      reported_reference: declined.reference,
      reported_outcome: "FAILED",
      reported_amount_minor: declined.order?.total_minor,
      reported_currency: declined.order?.currency,
    })

    const afterDecline = await statusOf(declined.order?.id)

    check(
      "a declined payment leaves the order awaiting payment",
      afterDecline.data?.status === "PENDING_PAYMENT" &&
        afterDecline.data?.paid_at === null,
      afterDecline.data
    )

    // -----------------------------------------------------------------------
    // Drill 3: a provider reporting the wrong amount is refused
    // -----------------------------------------------------------------------

    const mismatch = await newOrder(fixture, "mismatch")

    const refused = await admin.rpc("apply_payment_result", {
      payment_provider_key: PROVIDER,
      reported_event_id: `drill-evt-mismatch-${RUN_ID}`,
      reported_reference: mismatch.reference,
      reported_outcome: "SUCCEEDED",
      // A tenth of what the order is for.
      reported_amount_minor: 250,
      reported_currency: mismatch.order?.currency,
    })

    const afterMismatch = await statusOf(mismatch.order?.id)

    check(
      "a mismatched amount is refused and the order is not paid",
      refused.data?.[0]?.applied === false &&
        typeof refused.data?.[0]?.rejection_reason === "string" &&
        afterMismatch.data?.status === "PENDING_PAYMENT",
      { refusal: refused.data?.[0], order: afterMismatch.data }
    )

    // -----------------------------------------------------------------------
    // Drill 4: a conversion delivery under an outage
    // -----------------------------------------------------------------------

    // Tracking was configured before the payments above, so the order the replay
    // drill paid queued a Purchase of its own.
    const { data: deliveryRows } = await admin
      .from("conversion_deliveries")
      .select("id, status, attempts, last_error")
      .eq("store_id", fixture.storeId)

    check(
      "the paid order queued a conversion delivery",
      (deliveryRows ?? []).some((row) => row.status === "PENDING"),
      deliveryRows
    )

    const deliveryId = (deliveryRows ?? [])[0]?.id ?? ""

    const restore = failHost(/graph\.facebook\.com/)

    const outage = await deliverPendingConversionsWith(
      admin as unknown as Parameters<typeof deliverPendingConversionsWith>[0]
    )

    const { data: afterOutage } = await admin
      .from("conversion_deliveries")
      .select("status, attempts, last_error")
      .eq("id", deliveryId)
      .single()

    check(
      "an outage leaves the delivery pending with the provider's error",
      outage.failed >= 1 &&
        afterOutage?.status === "PENDING" &&
        (afterOutage?.attempts ?? 0) >= 1 &&
        typeof afterOutage?.last_error === "string",
      { summary: outage, delivery: afterOutage }
    )

    // Drive it to the ceiling: each attempt is a retry, and the last one sets it
    // aside for an operator rather than retrying forever.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await admin
        .from("conversion_deliveries")
        .update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() })
        .eq("id", deliveryId)

      await deliverPendingConversionsWith(
        admin as unknown as Parameters<typeof deliverPendingConversionsWith>[0]
      )
    }

    const { data: deadLettered } = await admin
      .from("conversion_deliveries")
      .select("status")
      .eq("id", deliveryId)
      .single()

    check(
      "a delivery that cannot be sent is dead-lettered, not retried forever",
      deadLettered?.status === "FAILED",
      deadLettered
    )

    restore()

    // An operator can put it back; a merchant cannot touch it at all.
    const { error: merchantRequeueError } = await fixture.client.rpc(
      "requeue_conversion_delivery",
      { p_delivery_id: deliveryId, p_reason: "please" }
    )

    check(
      "a merchant cannot requeue a dead-lettered delivery",
      Boolean(merchantRequeueError),
      merchantRequeueError?.code ?? merchantRequeueError?.message
    )

    const operator = await createUser("operator")
    operatorId = operator.userId

    await admin.from("platform_admins").insert({
      user_id: operator.userId,
      email: operator.email,
      note: "drill",
    })

    const { error: requeueError } = await operator.client.rpc(
      "requeue_conversion_delivery",
      { p_delivery_id: deliveryId, p_reason: "provider recovered" }
    )

    const { data: requeued } = await admin
      .from("conversion_deliveries")
      .select("status, attempts")
      .eq("id", deliveryId)
      .single()

    check(
      "an operator can requeue it with a fresh budget",
      !requeueError && requeued?.status === "PENDING" && requeued?.attempts === 0,
      { error: requeueError?.message, requeued }
    )

    // -----------------------------------------------------------------------
    // Drill 5: the outbox retries and then dead-letters
    // -----------------------------------------------------------------------

    const { data: outboxRow } = await admin
      .from("tenant_outbox_events")
      .insert({
        workspace_id: fixture.workspaceId,
        topic: "order.paid",
        payload: { orderId: first.order?.id },
        idempotency_key: `drill-outbox-${RUN_ID}`,
        available_at: "2000-01-01T00:00:00.000Z",
      })
      .select("id")
      .single()

    const outboxId = outboxRow?.id ?? ""

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await admin
        .from("tenant_outbox_events")
        .update({ available_at: "2000-01-01T00:00:00.000Z" })
        .eq("id", outboxId)

      const claimed = await admin.rpc("claim_outbox_events", { p_limit: 100 })

      const claimedIds = ((claimed.data ?? []) as { id: string }[]).map(
        (row) => row.id
      )

      if (claimedIds.includes(outboxId)) {
        await admin.rpc("settle_outbox_event", {
          p_event_id: outboxId,
          p_delivered: false,
          p_error: "email provider unreachable",
        })
      }
    }

    const { data: outboxAfter } = await admin
      .from("tenant_outbox_events")
      .select("status, attempts, last_error")
      .eq("id", outboxId)
      .single()

    check(
      "an undeliverable notification is dead-lettered at the ceiling",
      outboxAfter?.status === "DEAD_LETTER" &&
        outboxAfter?.attempts === 5 &&
        outboxAfter?.last_error === "email provider unreachable",
      outboxAfter
    )
  } finally {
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

    if (operatorId) {
      await admin.from("platform_admins").delete().eq("user_id", operatorId)
      await admin.auth.admin.deleteUser(operatorId)
    }
  }

  console.log()
  finish("provider failure")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
