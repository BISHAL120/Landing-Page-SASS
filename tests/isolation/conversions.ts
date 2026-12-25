/**
 * Conversion tracking tests: the token's write-only property, tenant isolation,
 * the consent gate, and the Purchase pipeline from a verified payment.
 *
 * The cases that matter are the ones where a mistake leaks a credential or
 * loses attribution: a token that a client can read, one store reading another's
 * configuration, a conversion sent without consent, or a paid order that never
 * produces a server-side Purchase.
 *
 *   pnpm legacy:conversions
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "conversion-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
  email: string
}

async function createUser(name: string): Promise<{ userId: string; email: string; client: SupabaseClient }> {
  const email = `conversion-${name}-${RUN_ID}@example.com`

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

  return { userId: created.user.id, email, client }
}

async function createFixture(name: string): Promise<Fixture> {
  const owner = await createUser(name)

  const { data: workspace, error: workspaceError } = await owner.client.rpc(
    "create_workspace",
    {
      workspace_name: `${name} Workspace`,
      workspace_slug: `${name}-conv-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const { data: store, error: storeError } = await owner.client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: `${name}-conv-${RUN_ID}`,
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  const { error: publishError } = await admin
    .from("stores")
    .update({ status: "PUBLISHED" })
    .eq("id", store.id)

  if (publishError) {
    throw new Error(`could not publish store: ${publishError.message}`)
  }

  const { error: productError } = await admin.from("products").insert({
    workspace_id: workspace.id,
    store_id: store.id,
    title: `${name} Product`,
    price_minor: 2500,
    currency: "USD",
    availability: "AVAILABLE",
  })

  if (productError) {
    throw new Error(`could not create product: ${productError.message}`)
  }

  return {
    userId: owner.userId,
    client: owner.client,
    workspaceId: workspace.id,
    storeId: store.id,
    email: owner.email,
  }
}

/** A paid order, reached the way the checkout reaches one. */
async function paidOrder(
  fixture: Fixture,
  key: string,
  consent: Record<string, boolean>
) {
  const { data: order } = await admin.rpc("create_order", {
    target_store_id: fixture.storeId,
    order_quantity: 1,
    customer_data: {
      email: `shopper-${key}-${RUN_ID}@example.com`,
      name: "Test Shopper",
      phone: "+1 (555) 000-0000",
      consent,
    },
    target_variant_id: null,
    idempotency_key: `conv-${key}-${RUN_ID}`,
  })

  // The trigger fires on the transition, which is what a verified payment
  // produces - so this goes through the same path rather than inventing a paid
  // row that never passed a state machine.
  await admin
    .from("orders")
    .update({ status: "PAID", paid_at: new Date().toISOString() })
    .eq("id", order?.id ?? "")

  return order
}

async function main() {
  console.log(`Conversion test (${config.target})\n`)

  let owner: Fixture | undefined
  let outsider: Fixture | undefined
  let staffUserId: string | undefined
  let adminUserId: string | undefined

  try {
    owner = await createFixture("owner")
    outsider = await createFixture("outsider")

    const storeId = owner.storeId

    // A STAFF member, because configuring tracking is an administrative act.
    const staff = await createUser("staff")
    staffUserId = staff.userId

    await admin.from("workspace_memberships").insert({
      workspace_id: owner.workspaceId,
      user_id: staff.userId,
      role: "STAFF",
      status: "ACTIVE",
    })

    // -----------------------------------------------------------------------
    // The plan gate
    // -----------------------------------------------------------------------

    // Checked against a workspace that has not been granted the feature: the
    // catalogue seeds it as not included on Free, and this is what makes the
    // matrix the merchant is shown match the behaviour.
    const { data: outsiderStore } = await admin
      .from("stores")
      .select("id")
      .eq("workspace_id", outsider.workspaceId)
      .single()

    const { error: planGateError } = await outsider.client.rpc(
      "save_store_conversion_integration",
      {
        target_store_id: outsiderStore?.id,
        p_pixel_id: "2222222222",
        p_test_event_code: null,
        p_enabled: true,
      }
    )

    check(
      "a plan without conversion tracking is refused",
      planGateError?.code === "42501",
      planGateError?.code ?? planGateError?.message
    )

    // The owner's workspace is put on a plan that includes it, so the rest of
    // the suite exercises the pipeline rather than the gate.
    const { error: conversionGrantError } = await admin
      .from("entitlement_grants")
      .insert({
        workspace_id: owner.workspaceId,
        feature_key: "integrations.meta_conversion",
        value: true,
        reason: "conversion test grant",
      })

    if (conversionGrantError) {
      throw new Error(
        `could not grant conversion tracking: ${conversionGrantError.message}`
      )
    }

    // -----------------------------------------------------------------------
    // Configuring the integration
    // -----------------------------------------------------------------------

    const { error: directWriteError } = await owner.client
      .from("store_conversion_integrations")
      .insert({
        workspace_id: owner.workspaceId,
        store_id: storeId,
        provider: "META",
        enabled: true,
        pixel_id: "1111111111",
      })

    check(
      "a merchant cannot write the integration table directly",
      Boolean(directWriteError),
      directWriteError?.code ?? directWriteError?.message
    )

    const { error: staffSaveError } = await staff.client.rpc(
      "save_store_conversion_integration",
      {
        target_store_id: storeId,
        p_pixel_id: "1111111111",
        p_test_event_code: null,
        p_enabled: true,
      }
    )

    check(
      "a STAFF member cannot configure tracking",
      staffSaveError?.code === "42501",
      staffSaveError?.code ?? staffSaveError?.message
    )

    const { error: noPixelError } = await owner.client.rpc(
      "save_store_conversion_integration",
      {
        target_store_id: storeId,
        p_pixel_id: null,
        p_test_event_code: null,
        p_enabled: true,
      }
    )

    check(
      "enabling without a Pixel id is refused",
      noPixelError?.code === "22023",
      noPixelError?.code ?? noPixelError?.message
    )

    const { error: saveError } = await owner.client.rpc(
      "save_store_conversion_integration",
      {
        target_store_id: storeId,
        p_pixel_id: "1234567890",
        p_test_event_code: "TEST12345",
        p_enabled: true,
        p_replace_token: true,
        p_token_ciphertext: "ciphertext-placeholder-value",
        p_token_hint: "…abcd",
      }
    )

    check("an owner can configure tracking", !saveError, saveError?.message)

    // -----------------------------------------------------------------------
    // The token is write-only
    // -----------------------------------------------------------------------

    const { data: masked, error: maskedError } = await owner.client
      .from("store_conversion_integrations")
      .select("pixel_id, token_hint, enabled, test_event_code")
      .eq("store_id", storeId)
      .maybeSingle()

    check(
      "a member can read the masked configuration",
      !maskedError &&
        masked?.pixel_id === "1234567890" &&
        masked?.token_hint === "…abcd" &&
        masked?.enabled === true,
      { error: maskedError?.message, masked }
    )

    const { data: tokenRead, error: tokenReadError } = await owner.client
      .from("store_conversion_integrations")
      .select("token_ciphertext")
      .eq("store_id", storeId)
      .maybeSingle()

    // The column is not granted at all, so the read is refused rather than
    // returning null - which is the stronger guarantee.
    check(
      "the token column cannot be read by a client",
      Boolean(tokenReadError) || tokenRead === null,
      { error: tokenReadError?.code ?? tokenReadError?.message, tokenRead }
    )

    const { error: secretError } = await owner.client.rpc(
      "conversion_integration_secret",
      { target_store_id: storeId }
    )

    check(
      "a merchant cannot call the secret reader",
      Boolean(secretError),
      secretError?.code ?? secretError?.message
    )

    // -----------------------------------------------------------------------
    // Tenant isolation
    // -----------------------------------------------------------------------

    const { data: outsiderRows } = await outsider.client
      .from("store_conversion_integrations")
      .select("id")
      .eq("store_id", storeId)

    check(
      "another workspace reads none of this integration",
      (outsiderRows ?? []).length === 0,
      outsiderRows
    )

    const { error: outsiderSaveError } = await outsider.client.rpc(
      "save_store_conversion_integration",
      {
        target_store_id: storeId,
        p_pixel_id: "9999999999",
        p_test_event_code: null,
        p_enabled: true,
      }
    )

    check(
      "a non-member cannot configure another store",
      outsiderSaveError?.code === "42501",
      outsiderSaveError?.code ?? outsiderSaveError?.message
    )

    // -----------------------------------------------------------------------
    // A verified payment produces a Purchase
    // -----------------------------------------------------------------------

    const order = await paidOrder(owner, "one", { marketing: true })

    const { data: events } = await admin
      .from("conversion_events")
      .select("id, name, source, event_id, value_minor, currency, order_id")
      .eq("store_id", storeId)

    const purchase = (events ?? []).find((event) => event.name === "PURCHASE")

    check(
      "a paid order records a server-side Purchase",
      purchase?.source === "SERVER" &&
        purchase?.event_id === `purchase:${order?.public_id}` &&
        purchase?.value_minor === 2500 &&
        purchase?.currency === "USD",
      { events, publicId: order?.public_id }
    )

    const { data: deliveries } = await admin
      .from("conversion_deliveries")
      .select("id, status, attempts, conversion_event_id")
      .eq("store_id", storeId)

    check(
      "the Purchase is queued for delivery",
      (deliveries ?? []).length === 1 &&
        deliveries?.[0]?.status === "PENDING" &&
        deliveries?.[0]?.conversion_event_id === purchase?.id,
      deliveries
    )

    // Re-queuing the same conversion must not create a second one: this is the
    // dedup that keeps a retried trigger or a replayed payment to one Purchase.
    const { data: repeatEventId } = await admin.rpc("record_conversion_event", {
      target_store_id: storeId,
      p_name: "PURCHASE",
      p_source: "SERVER",
      p_event_id: `purchase:${order?.public_id}`,
      p_occurred_at: new Date().toISOString(),
      p_value_minor: 2500,
      p_currency: "USD",
      p_order_id: order?.id,
      p_consent: { marketing: true },
    })

    const { data: afterDedup } = await admin
      .from("conversion_deliveries")
      .select("id")
      .eq("store_id", storeId)

    check(
      "recording the same conversion twice changes nothing",
      repeatEventId === purchase?.id && (afterDedup ?? []).length === 1,
      { repeatEventId, purchaseId: purchase?.id, deliveries: afterDedup?.length }
    )

    // -----------------------------------------------------------------------
    // Consent
    // -----------------------------------------------------------------------

    await admin
      .from("store_settings")
      .update({ analytics_consent_mode: "REQUIRED" })
      .eq("store_id", storeId)

    await paidOrder(owner, "two", {})

    const { data: requiredEvents } = await admin
      .from("conversion_events")
      .select("event_id")
      .eq("store_id", storeId)

    const { data: requiredDeliveries } = await admin
      .from("conversion_deliveries")
      .select("id")
      .eq("store_id", storeId)

    check(
      "without consent the event is recorded but not dispatched",
      (requiredEvents ?? []).length === 2 && (requiredDeliveries ?? []).length === 1,
      { events: requiredEvents?.length, deliveries: requiredDeliveries?.length }
    )

    await paidOrder(owner, "three", { marketing: true })

    const { data: grantedDeliveries } = await admin
      .from("conversion_deliveries")
      .select("id")
      .eq("store_id", storeId)

    check(
      "with consent the conversion is queued",
      (grantedDeliveries ?? []).length === 2,
      grantedDeliveries?.length
    )

    // -----------------------------------------------------------------------
    // The delivery queue
    // -----------------------------------------------------------------------

    const { error: clientClaimError } = await owner.client.rpc(
      "claim_conversion_deliveries",
      { p_limit: 5 }
    )

    check(
      "a merchant cannot claim deliveries",
      Boolean(clientClaimError),
      clientClaimError?.code ?? clientClaimError?.message
    )

    const { data: claimed } = await admin.rpc("claim_conversion_deliveries", {
      p_limit: 5,
    })

    check(
      "the service role can claim due deliveries",
      (claimed ?? []).length === 2 && claimed?.[0]?.attempts === 1,
      claimed
    )

    const deliveryId = claimed?.[0]?.delivery_id ?? ""

    await admin.rpc("settle_conversion_delivery", {
      p_delivery_id: deliveryId,
      p_delivered: true,
      p_response: { events_received: 1 },
    })

    const { data: delivered } = await admin
      .from("conversion_deliveries")
      .select("status, delivered_at")
      .eq("id", deliveryId)
      .single()

    check(
      "a delivered conversion is marked delivered",
      delivered?.status === "DELIVERED" && delivered?.delivered_at !== null,
      delivered
    )

    // -----------------------------------------------------------------------
    // Failure, dead-letter and operator retry
    // -----------------------------------------------------------------------

    const failingId = claimed?.[1]?.delivery_id ?? ""

    // Claim it enough times to reach the ceiling, failing each attempt.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await admin
        .from("conversion_deliveries")
        .update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() })
        .eq("id", failingId)

      await admin.rpc("claim_conversion_deliveries", { p_limit: 100 })
      await admin.rpc("settle_conversion_delivery", {
        p_delivery_id: failingId,
        p_delivered: false,
        p_error: "Meta 500: temporary",
      })
    }

    const { data: dead } = await admin
      .from("conversion_deliveries")
      .select("status, attempts")
      .eq("id", failingId)
      .single()

    check(
      "a delivery past the attempt ceiling is dead-lettered",
      dead?.status === "FAILED",
      dead
    )

    const { error: merchantRetryError } = await owner.client.rpc(
      "requeue_conversion_delivery",
      { p_delivery_id: failingId, p_reason: "please" }
    )

    check(
      "a merchant cannot retry a dead delivery",
      merchantRetryError?.code === "42501",
      merchantRetryError?.code ?? merchantRetryError?.message
    )

    const operator = await createUser("operator")
    adminUserId = operator.userId

    const { error: grantOperatorError } = await admin.from("platform_admins").insert({
      user_id: operator.userId,
      email: operator.email,
      note: "conversion test",
    })

    if (grantOperatorError) {
      throw new Error(`could not grant the operator: ${grantOperatorError.message}`)
    }

    const { error: retryError } = await operator.client.rpc(
      "requeue_conversion_delivery",
      { p_delivery_id: failingId, p_reason: "provider recovered" }
    )

    const { data: requeued } = await admin
      .from("conversion_deliveries")
      .select("status, attempts")
      .eq("id", failingId)
      .single()

    check(
      "an operator can requeue a dead delivery with a fresh budget",
      !retryError && requeued?.status === "PENDING" && requeued?.attempts === 0,
      { error: retryError?.message, requeued }
    )

    // -----------------------------------------------------------------------
    // Disabling stops new deliveries but keeps the record
    // -----------------------------------------------------------------------

    await admin
      .from("store_settings")
      .update({ analytics_consent_mode: "OPTIONAL" })
      .eq("store_id", storeId)

    await owner.client.rpc("save_store_conversion_integration", {
      target_store_id: storeId,
      p_pixel_id: "1234567890",
      p_test_event_code: null,
      p_enabled: false,
    })

    await paidOrder(owner, "four", { marketing: true })

    const { data: afterDisableEvents } = await admin
      .from("conversion_events")
      .select("id")
      .eq("store_id", storeId)

    const { data: afterDisableDeliveries } = await admin
      .from("conversion_deliveries")
      .select("id")
      .eq("store_id", storeId)

    check(
      "a disabled integration records the event but queues nothing",
      (afterDisableEvents ?? []).length === 4 &&
        (afterDisableDeliveries ?? []).length === 2,
      {
        events: afterDisableEvents?.length,
        deliveries: afterDisableDeliveries?.length,
      }
    )

    await owner.client.rpc("remove_store_conversion_integration", {
      target_store_id: storeId,
    })

    const { data: removed } = await admin
      .from("store_conversion_integrations")
      .select("id")
      .eq("store_id", storeId)

    check("removing the integration deletes it", (removed ?? []).length === 0, removed)
  } finally {
    for (const fixture of [owner, outsider]) {
      if (fixture) {
        for (const userId of [fixture.userId, staffUserId, adminUserId]) {
          if (!userId) {
            continue
          }

          await admin.from("platform_admins").delete().eq("user_id", userId)
        }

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

    for (const userId of [staffUserId, adminUserId]) {
      if (userId) {
        await admin.auth.admin.deleteUser(userId)
      }
    }
  }

  console.log()
  finish("conversion")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
