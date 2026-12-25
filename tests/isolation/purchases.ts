/**
 * Paid marketplace purchases.
 *
 * A recorded purchase must actually grant the section: the install gate resolves
 * ownership from `workspace_library_items`, so the test proves the library row is
 * what makes a PURCHASE variant installable, not a plan.
 *
 * The catalogue is global seed data, so the variant this test re-prices is
 * restored in `finally` — a suite that leaves a section premium breaks the next
 * one to run.
 *
 *   pnpm legacy:purchases
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "purchases-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `purchase-${name}-${RUN_ID}@example.com`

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
      workspace_slug: `purchase-${name}-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

type PriceRow = {
  id: string
  entitlement_type: string
  currency: string
  amount_minor: number
  active: boolean
  active_to: string | null
}

type VariantSnapshot = {
  id: string
  lifecycle: string
  /**
   * Every active price row before the test. A variant can carry more than one
   * (the catalogue does), and restoring only "the" price would lose the rest —
   * so the whole set is captured and put back.
   */
  prices: PriceRow[]
}

async function main() {
  console.log(`Marketplace purchase test (${config.target})\n`)

  let owner: Fixture | undefined
  let operator: Fixture | undefined
  let outsider: Fixture | undefined
  let snapshot: VariantSnapshot | undefined

  try {
    owner = await createFixture("owner")
    operator = await createFixture("operator")
    outsider = await createFixture("outsider")

    const { error: grantError } = await admin.from("platform_admins").insert({
      user_id: operator.userId,
      email: `purchase-operator-${RUN_ID}@example.com`,
      note: "purchase test",
    })

    if (grantError) {
      throw new Error(`could not grant the operator: ${grantError.message}`)
    }

    // -----------------------------------------------------------------------
    // Make one variant a paid section, snapshotting what it was
    // -----------------------------------------------------------------------

    const { data: variant } = await admin
      .from("marketplace_variants")
      .select("id, lifecycle, registry_key")
      .limit(1)
      .single()

    if (!variant) {
      throw new Error("no marketplace variant to test with")
    }

    // Every row, active or not, so the restore is exact: a filter here would
    // have to guess the catalogue's active/active_to convention, and guessing
    // wrong silently drops a price.
    const { data: prices, error: pricesError } = await admin
      .from("marketplace_prices")
      .select("id, entitlement_type, currency, amount_minor, active, active_to")
      .eq("variant_id", variant.id)

    // Abort before mutating: a failed snapshot read would otherwise look like
    // "this variant has no prices", and the restore would delete the real ones.
    if (pricesError) {
      throw new Error(`could not snapshot prices: ${pricesError.message}`)
    }

    snapshot = {
      id: variant.id,
      lifecycle: variant.lifecycle,
      prices: (prices ?? []) as PriceRow[],
    }

    const { error: priceError } = await operator.client.rpc(
      "admin_save_marketplace_variant",
      {
        p_variant_id: variant.id,
        p_lifecycle: "PUBLISHED",
        p_entitlement_type: "PURCHASE",
        p_currency: "USD",
        p_amount_minor: 1500,
      }
    )

    if (priceError) {
      throw new Error(`could not set the price: ${priceError.message}`)
    }

    // -----------------------------------------------------------------------
    // The gate refuses an unbought premium section
    // -----------------------------------------------------------------------

    const { data: unownedGate } = await owner.client.rpc("can_install_section", {
      target_workspace_id: owner.workspaceId,
      target_variant_id: variant.id,
    })

    check(
      "an unbought premium section is refused",
      unownedGate?.[0]?.allowed === false &&
        unownedGate?.[0]?.reason === "PURCHASE_REQUIRED",
      unownedGate
    )

    // -----------------------------------------------------------------------
    // Recording the purchase
    // -----------------------------------------------------------------------

    const { error: outsiderError } = await outsider.client.rpc(
      "admin_record_marketplace_purchase",
      {
        p_workspace_id: owner.workspaceId,
        p_variant_id: variant.id,
        p_amount_minor: 1500,
        p_currency: "USD",
        p_reference: "NOT-MINE",
        p_reason: "not mine to do",
      }
    )

    check(
      "a merchant cannot record a purchase",
      outsiderError?.code === "42501",
      outsiderError?.code
    )

    const { data: purchaseId, error: purchaseError } = await operator.client.rpc(
      "admin_record_marketplace_purchase",
      {
        p_workspace_id: owner.workspaceId,
        p_variant_id: variant.id,
        p_amount_minor: 1500,
        p_currency: "USD",
        p_reference: `BANK-${RUN_ID}`,
        p_reason: "paid by transfer",
      }
    )

    check(
      "an operator can record a purchase",
      !purchaseError && typeof purchaseId === "string",
      { error: purchaseError?.message, purchaseId }
    )

    const { data: libraryRow } = await admin
      .from("workspace_library_items")
      .select("source, status, source_id")
      .eq("workspace_id", owner.workspaceId)
      .eq("variant_id", variant.id)
      .eq("status", "ACTIVE")
      .maybeSingle()

    check(
      "the purchase writes an active PURCHASE library row",
      libraryRow?.source === "PURCHASE" && libraryRow?.source_id === purchaseId,
      libraryRow
    )

    const { data: gate } = await owner.client.rpc("can_install_section", {
      target_workspace_id: owner.workspaceId,
      target_variant_id: variant.id,
    })

    check(
      "the install gate now resolves the section as owned by purchase",
      gate?.[0]?.allowed === true && gate?.[0]?.source === "PURCHASE",
      gate
    )

    const { data: attempt } = await admin
      .from("platform_payment_attempts")
      .select("context, status, amount_minor, purchase_id")
      .eq("purchase_id", purchaseId ?? "")
      .maybeSingle()

    check(
      "the purchase is recorded in the platform ledger",
      attempt?.context === "MARKETPLACE" &&
        attempt?.status === "SUCCEEDED" &&
        attempt?.amount_minor === 1500,
      attempt
    )

    const { error: duplicateError } = await operator.client.rpc(
      "admin_record_marketplace_purchase",
      {
        p_workspace_id: owner.workspaceId,
        p_variant_id: variant.id,
        p_amount_minor: 1500,
        p_currency: "USD",
        p_reference: `BANK2-${RUN_ID}`,
        p_reason: "again",
      }
    )

    check(
      "the same section cannot be bought twice",
      duplicateError?.code === "22023",
      duplicateError?.code
    )
  } finally {
    // Put the catalogue back exactly as it was, with direct service-role writes:
    // the admin RPC is operator-guarded and the service client has no auth.uid(),
    // so a refused restore here would silently leave a section premium — which
    // is exactly what breaks the marketplace suite that runs before this one.
    if (snapshot) {
      const restoreErrors: string[] = []

      // Remove the rows the test created first, then restore the originals: a
      // partial unique index allows only one active price per variant, so
      // reactivating the original while the test's row exists is refused — and
      // the refusal would leave the catalogue with no active price at all.
      const restoredIds = snapshot.prices.map((price) => price.id)

      let remove = admin
        .from("marketplace_prices")
        .delete()
        .eq("variant_id", snapshot.id)

      if (restoredIds.length > 0) {
        remove = remove.not("id", "in", `(${restoredIds.join(",")})`)
      }

      const { error: removeError } = await remove

      if (removeError) restoreErrors.push(removeError.message)

      // Then put each original row back exactly as it was.
      for (const price of snapshot.prices) {
        const { error } = await admin
          .from("marketplace_prices")
          .update({
            entitlement_type: price.entitlement_type as never,
            currency: price.currency,
            amount_minor: price.amount_minor,
            active: price.active,
            active_to: price.active_to,
          })
          .eq("id", price.id)

        if (error) restoreErrors.push(error.message)
      }

      const { error: lifecycleError } = await admin
        .from("marketplace_variants")
        .update({ lifecycle: snapshot.lifecycle as never })
        .eq("id", snapshot.id)

      if (lifecycleError) restoreErrors.push(lifecycleError.message)

      // Verified, not assumed: a silently failed restore is how a section stays
      // premium and breaks the marketplace suite that runs before this one.
      const { data: afterPrices } = await admin
        .from("marketplace_prices")
        .select("id, active")
        .eq("variant_id", snapshot.id)

      const activeAfter = (afterPrices ?? [])
        .filter((price) => price.active)
        .map((price) => price.id)
        .sort()
      const activeBefore = snapshot.prices
        .filter((price) => price.active)
        .map((price) => price.id)
        .sort()

      check(
        "the catalogue is restored exactly",
        restoreErrors.length === 0 &&
          JSON.stringify(activeAfter) === JSON.stringify(activeBefore),
        { restoreErrors, activeAfter, activeBefore }
      )
    }

    for (const fixture of [owner, operator, outsider]) {
      if (fixture) {
        await admin.from("platform_admins").delete().eq("user_id", fixture.userId)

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
  }

  console.log()
  finish("purchases")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
