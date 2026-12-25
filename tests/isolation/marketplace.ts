/**
 * Marketplace catalogue, ownership and install-gate tests.
 *
 * Two properties carry the weight here:
 *
 * - **Nothing is written when an install is refused.** A save that consumed a
 *   plan slot and then failed would charge a merchant for a page that was never
 *   stored.
 * - **A section already on a page is never gated again.** Promoting a variant to
 *   a paid tier, or a plan lapsing, must not wedge a page that already uses it
 *   (requirement 8.4). The gate applies to what a save is *adding*.
 *
 * The suites that exercise the rest of this feature live in the app: the page
 * save path calls `sync_section_installations`, and the catalogue calls
 * `can_install_sections`. Both are the same SQL rule, and it is that rule these
 * checks pin down.
 *
 *   pnpm legacy:marketplace
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { publishedRegistryKeys } from "../../lib/marketplace/catalog.ts"
import { createStarterDocument } from "../../lib/sections/starter.ts"
import { sectionKey } from "../../lib/sections/types.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "marketplace-test-password-1234"

/** The variant promoted to PLAN during this run, then restored. */
const PREMIUM_KEY = "gallery/grid@1"
/** A free variant the fixtures install. */
const FREE_KEY = "hero/split@1"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
}

type VariantRow = { id: string; item_id: string; registry_key: string | null }

async function createUser(name: string): Promise<{ userId: string; client: SupabaseClient }> {
  const email = `marketplace-${name}-${RUN_ID}@example.com`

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

  return { userId: created.user.id, client }
}

async function createFixture(name: string): Promise<Fixture> {
  const { userId, client } = await createUser(name)

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    {
      workspace_name: `${name} Co`,
      workspace_slug: `marketplace-${name}-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const { data: store, error: storeError } = await client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: `marketplace-${name}-${RUN_ID}`,
    store_currency: "USD",
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  return { userId, client, workspaceId: workspace.id, storeId: store.id }
}

async function variantByKey(registryKey: string): Promise<VariantRow> {
  const { data } = await admin
    .from("marketplace_variants")
    .select("id, item_id, registry_key")
    .eq("registry_key", registryKey)
    .single()

  if (!data) {
    throw new Error(`no catalogue variant for ${registryKey}`)
  }

  return data
}

/** The library rows for a workspace, ACTIVE only. */
async function library(workspaceId: string) {
  const { data } = await admin
    .from("workspace_library_items")
    .select("variant_id, source, status")
    .eq("workspace_id", workspaceId)
    .eq("status", "ACTIVE")

  return data ?? []
}

/** Installations for a store that have not been removed. */
async function installations(storeId: string) {
  const { data } = await admin
    .from("section_installations")
    .select("variant_id, removed_at")
    .eq("store_id", storeId)

  return (data ?? []).filter((row) => row.removed_at === null)
}

/**
 * A variant this run promoted to PLAN, with what is needed to put it back: the
 * price rows that existed before, and which of them was in force.
 *
 * Restoring by hand rather than calling the admin function again matters. Every
 * `admin_save_marketplace_variant` appends a price row by design, so a suite that
 * "restores" that way leaves history behind on every run and the catalogue drifts
 * further from the seed each time it is executed.
 */
type PromotedVariant = {
  variantId: string
  originalPriceIds: string[]
  originalActivePriceId: string | undefined
}

/** One row of the install gate's answer. */
type InstallDecisionRow = {
  registry_key: string
  allowed: boolean
  source: string | null
  reason: string | null
}

async function main() {
  console.log(`Marketplace test (${config.target})\n`)

  let owner: Fixture | undefined
  let outsider: Fixture | undefined
  let operatorUserId: string | undefined
  let operatorClient: SupabaseClient | undefined
  let premiumVariantId: string | undefined
  let freeVariant: VariantRow | undefined
  let versionedVariantId: string | undefined
  const promoted: PromotedVariant[] = []

  try {
    // -----------------------------------------------------------------------
    // Catalogue matches the compiled registry
    // -----------------------------------------------------------------------
    // The seed and the registry are two lists that must agree. This is the check
    // that makes the duplication survivable.

    const { data: catalogRows } = await admin
      .from("marketplace_variants")
      .select("registry_key")

    const catalogKeys = (catalogRows ?? [])
      .map((row) => row.registry_key)
      .filter((key): key is string => typeof key === "string")
      .sort()
    const expectedKeys = [...publishedRegistryKeys()].sort()

    check(
      "the catalogue covers exactly the published registry",
      JSON.stringify(catalogKeys) === JSON.stringify(expectedKeys),
      {
        missing: expectedKeys.filter((key) => !catalogKeys.includes(key)),
        extra: catalogKeys.filter((key) => !expectedKeys.includes(key)),
      }
    )

    // A starter-template section that is not free would make "Start with a
    // template" produce a document the save gate refuses.
    const { data: priceRows } = await admin
      .from("marketplace_prices")
      .select("variant_id, entitlement_type, active, active_to")
      .eq("active", true)

    const { data: variantRows } = await admin
      .from("marketplace_variants")
      .select("id, registry_key")

    const freeByVariant = new Map(
      (priceRows ?? [])
        .filter((price) => price.active_to === null)
        .map((price) => [price.variant_id, price.entitlement_type])
    )
    const priceByKey = new Map(
      (variantRows ?? []).map((variant) => [
        variant.registry_key,
        freeByVariant.get(variant.id) ?? "FREE",
      ])
    )

    const starterKeys = createStarterDocument().sections.map((section) =>
      sectionKey(section.component, section.variant, section.version)
    )

    check(
      "every starter-template section is available on the free plan",
      starterKeys.every((key) => priceByKey.get(key) === "FREE"),
      starterKeys.filter((key) => priceByKey.get(key) !== "FREE")
    )

    // -----------------------------------------------------------------------
    // Fixtures and operator
    // -----------------------------------------------------------------------

    owner = await createFixture("owner")
    outsider = await createFixture("outsider")
    freeVariant = await variantByKey(FREE_KEY)

    const operator = await createUser("operator")
    operatorUserId = operator.userId
    operatorClient = operator.client

    const { error: grantAdminError } = await admin
      .from("platform_admins")
      .insert({ user_id: operatorUserId, email: `marketplace-operator-${RUN_ID}@example.com`, note: "test" })

    check("an operator can be granted", !grantAdminError, grantAdminError?.message)

    /**
     * Promotes a variant to PLAN, remembering the price rows so the run can put
     * the catalogue back exactly as it found it.
     */
    async function promoteToPlan(registryKey: string): Promise<{
      variantId: string
      error: string | undefined
    }> {
      const variant = await variantByKey(registryKey)
      const existing =
        (
          await admin
            .from("marketplace_prices")
            .select("id, active")
            .eq("variant_id", variant.id)
        ).data ?? []

      promoted.push({
        variantId: variant.id,
        originalPriceIds: existing.map((row) => row.id),
        originalActivePriceId: existing.find((row) => row.active)?.id,
      })

      const { error } = await operatorClient!.rpc(
        "admin_save_marketplace_variant",
        {
          p_variant_id: variant.id,
          p_lifecycle: "PUBLISHED",
          p_entitlement_type: "PLAN",
          p_currency: "USD",
          p_amount_minor: 0,
        }
      )

      return { variantId: variant.id, error: error?.message }
    }

    // -----------------------------------------------------------------------
    // A free section installs, records ownership, and is idempotent
    // -----------------------------------------------------------------------

    const first = await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [FREE_KEY],
      target_new_registry_keys: [FREE_KEY],
    })

    check(
      "installing a free section is allowed",
      !first.error && first.data?.[0]?.allowed === true && first.data?.[0]?.source === "FREE",
      first.error?.message ?? first.data
    )

    const freeLibrary = (await library(owner.workspaceId)).filter(
      (row) => row.variant_id === freeVariant!.id
    )

    check(
      "a free install records ownership",
      freeLibrary.length === 1 && freeLibrary[0]!.source === "FREE",
      freeLibrary
    )

    check(
      "a free install records the placement",
      (await installations(owner.storeId)).some(
        (row) => row.variant_id === freeVariant!.id
      )
    )

    await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [FREE_KEY],
      target_new_registry_keys: [FREE_KEY],
    })

    check(
      "installing twice changes nothing",
      (await library(owner.workspaceId)).filter(
        (row) => row.variant_id === freeVariant!.id
      ).length === 1 &&
        (await installations(owner.storeId)).filter(
          (row) => row.variant_id === freeVariant!.id
        ).length === 1
    )

    // -----------------------------------------------------------------------
    // Removing it from the document keeps ownership
    // -----------------------------------------------------------------------

    await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [],
      target_new_registry_keys: [],
    })

    check(
      "emptying the page removes the placement",
      !(await installations(owner.storeId)).some(
        (row) => row.variant_id === freeVariant!.id
      )
    )

    check(
      "but ownership survives it",
      (await library(owner.workspaceId)).some(
        (row) => row.variant_id === freeVariant!.id
      )
    )

    // -----------------------------------------------------------------------
    // Promoting a variant to PLAN closes it to workspaces without an allowance
    // -----------------------------------------------------------------------

    const promotion = await promoteToPlan(PREMIUM_KEY)
    premiumVariantId = promotion.variantId

    check("an operator can promote a variant to PLAN", !promotion.error, promotion.error)

    const refusedAttempt = await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [PREMIUM_KEY],
      target_new_registry_keys: [PREMIUM_KEY],
    })

    check(
      "a Free workspace is refused a plan-included section",
      refusedAttempt.data?.[0]?.allowed === false &&
        refusedAttempt.data?.[0]?.reason === "PLAN_LIMIT_REACHED",
      refusedAttempt.data
    )

    check(
      "a refused install writes nothing",
      !(await library(owner.workspaceId)).some(
        (row) => row.variant_id === premiumVariantId
      ) &&
        !(await installations(owner.storeId)).some(
          (row) => row.variant_id === premiumVariantId
        )
    )

    // An existing section is never gated again. Nothing is marked as new, so the
    // gate is not consulted at all and the save cannot be refused — which is what
    // lets a promoted section stay on a working page.
    const grandfathered = await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [PREMIUM_KEY],
      target_new_registry_keys: [],
    })

    check(
      "a section already on the page is not gated again",
      !grandfathered.error && (grandfathered.data ?? []).length === 0,
      { error: grandfathered.error?.message, decisions: grandfathered.data }
    )

    // Back to a clean placement for the allowance checks below.
    await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [],
      target_new_registry_keys: [],
    })

    // -----------------------------------------------------------------------
    // A plan allowance makes it available
    // -----------------------------------------------------------------------

    const { error: allowanceError } = await admin.from("entitlement_grants").insert({
      workspace_id: owner.workspaceId,
      feature_key: "sections.plan_included",
      value: 1,
      reason: "marketplace test",
      issued_by: operatorUserId,
    })

    check("an allowance can be granted", !allowanceError, allowanceError?.message)

    const withAllowance = await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [PREMIUM_KEY],
      target_new_registry_keys: [PREMIUM_KEY],
    })

    check(
      "an included section installs when the plan allows it",
      withAllowance.data?.[0]?.allowed === true &&
        withAllowance.data?.[0]?.source === "PLAN",
      withAllowance.data
    )

    check(
      "and it is recorded as plan-owned",
      (await library(owner.workspaceId)).some(
        (row) => row.variant_id === premiumVariantId && row.source === "PLAN"
      )
    )

    const allowance = await owner.client.rpc("workspace_marketplace_allowance", {
      target_workspace_id: owner.workspaceId,
    })

    check(
      "the allowance reports the consumed slot",
      allowance.data?.[0]?.hard_limit === 1 &&
        allowance.data?.[0]?.used === 1 &&
        allowance.data?.[0]?.remaining === 0,
      allowance.data
    )

    // -----------------------------------------------------------------------
    // A batch cannot take more slots than the plan has
    // -----------------------------------------------------------------------
    // Each key was once evaluated against the same `used` count, so two PLAN keys
    // with one included slot both passed and the workspace ended up owning two.
    // The batch has to account for what it is about to consume.

    const secondKey = "features/grid@1"
    const secondPromotion = await promoteToPlan(secondKey)

    // Clear the slot the previous check consumed, leaving allowance 1, used 0,
    // and clear the placement too so "nothing was written" below is unambiguous.
    await admin
      .from("workspace_library_items")
      .delete()
      .eq("workspace_id", owner.workspaceId)
      .eq("source", "PLAN")

    await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [],
      target_new_registry_keys: [],
    })

    const batch = await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [PREMIUM_KEY, secondKey],
      target_new_registry_keys: [PREMIUM_KEY, secondKey],
    })

    const decisions: InstallDecisionRow[] = batch.data ?? []
    const grantedKeys = decisions.filter(
      (row) => row.allowed && row.source === "PLAN"
    )
    const refusedKeys = decisions.filter(
      (row) => row.reason === "PLAN_LIMIT_REACHED"
    )

    check(
      "a batch never grants more slots than the plan has",
      !batch.error &&
        secondPromotion.error === undefined &&
        grantedKeys.length === 1 &&
        refusedKeys.length === 1,
      decisions
    )

    const planRowsAfterBatch = (await library(owner.workspaceId)).filter(
      (row) => row.source === "PLAN"
    )
    const placementsAfterBatch = (await installations(owner.storeId)).filter(
      (row) =>
        row.variant_id === premiumVariantId ||
        row.variant_id === secondPromotion.variantId
    )

    // A refusal anywhere in the batch means the whole sync writes nothing, so
    // neither the refused section nor the allowed one is recorded.
    check(
      "a partly refused batch writes nothing at all",
      planRowsAfterBatch.length === 0 && placementsAfterBatch.length === 0,
      { planRowsAfterBatch, placementsAfterBatch }
    )

    // -----------------------------------------------------------------------
    // Operator grants and revocations
    // -----------------------------------------------------------------------

    const { error: revokeOwnershipError } = await admin
      .from("workspace_library_items")
      .delete()
      .eq("workspace_id", owner.workspaceId)
      .eq("variant_id", premiumVariantId)

    check(
      "test setup can clear the plan-owned row",
      !revokeOwnershipError,
      revokeOwnershipError?.message
    )

    await admin
      .from("entitlement_grants")
      .delete()
      .eq("workspace_id", owner.workspaceId)
      .eq("feature_key", "sections.plan_included")

    const { error: grantError } = await operatorClient.rpc(
      "admin_grant_marketplace_variant",
      {
        p_workspace_id: owner.workspaceId,
        p_variant_id: premiumVariantId,
        p_reason: "support gesture",
      }
    )

    check("an operator can grant a section", !grantError, grantError?.message)

    const granted = await owner.client.rpc("can_install_section", {
      target_workspace_id: owner.workspaceId,
      target_variant_id: premiumVariantId,
    })

    check(
      "a granted section reports its source",
      granted.data?.[0]?.allowed === true && granted.data?.[0]?.source === "GRANT",
      granted.data
    )

    const { error: revokeError } = await operatorClient.rpc(
      "admin_revoke_marketplace_variant",
      {
        p_workspace_id: owner.workspaceId,
        p_variant_id: premiumVariantId,
        p_reason: "grant withdrawn",
      }
    )

    check("an operator can revoke a grant", !revokeError, revokeError?.message)

    const afterRevoke = await owner.client.rpc("can_install_section", {
      target_workspace_id: owner.workspaceId,
      target_variant_id: premiumVariantId,
    })

    check(
      "a revoked section is refused again",
      afterRevoke.data?.[0]?.allowed === false,
      afterRevoke.data
    )

    // -----------------------------------------------------------------------
    // The audit trail records both
    // -----------------------------------------------------------------------

    const { data: auditRows } = await admin
      .from("platform_audit_log")
      .select("action, actor_id, details")
      .in("action", ["marketplace.granted", "marketplace.revoked"])
      .eq("target_id", owner.workspaceId)
      .order("created_at", { ascending: false })

    const actions = new Set((auditRows ?? []).map((row) => row.action))

    check(
      "granting and revoking are both audited",
      actions.has("marketplace.granted") &&
        actions.has("marketplace.revoked") &&
        (auditRows ?? []).every((row) => row.actor_id === operatorUserId),
      auditRows
    )

    // -----------------------------------------------------------------------
    // Ownership follows the item across a version bump
    // -----------------------------------------------------------------------

    const itemId = freeVariant.item_id
    const nextVersionKey = "hero/split@2"

    const { data: versioned, error: versionError } = await admin
      .from("marketplace_variants")
      .insert({ item_id: itemId, component: "hero", variant: "split", version: 2 })
      .select("id")
      .single()

    versionedVariantId = versioned?.id

    check("a v2 of an existing section can exist", !versionError, versionError?.message)

    const versionBump = await owner.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [nextVersionKey],
      target_new_registry_keys: [nextVersionKey],
    })

    check(
      "owning v1 lets a workspace install v2",
      versionBump.data?.[0]?.allowed === true,
      versionBump.data
    )

    // -----------------------------------------------------------------------
    // Refused for everyone who is not an admin of the workspace or of the platform
    // -----------------------------------------------------------------------

    const outsiderSync = await outsider.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [FREE_KEY],
      target_new_registry_keys: [FREE_KEY],
    })

    check(
      "a non-member cannot record installations",
      outsiderSync.error?.code === "42501",
      { code: outsiderSync.error?.code, message: outsiderSync.error?.message }
    )

    const outsiderGrant = await outsider.client.rpc("admin_grant_marketplace_variant", {
      p_workspace_id: owner.workspaceId,
      p_variant_id: premiumVariantId,
      p_reason: "not mine to give",
    })

    check(
      "a non-operator cannot grant a section",
      outsiderGrant.error?.code === "42501",
      outsiderGrant.error?.code
    )

    const outsiderSyncCatalog = await outsider.client.rpc(
      "admin_sync_marketplace_catalog",
      { p_variants: [] }
    )

    check(
      "a non-operator cannot sync the catalogue",
      outsiderSyncCatalog.error?.code === "42501",
      outsiderSyncCatalog.error?.code
    )

    // A STAFF member is in the workspace but is not an ADMIN, and installing
    // changes what the workspace owns.
    await admin.from("workspace_memberships").insert({
      workspace_id: owner.workspaceId,
      user_id: outsider.userId,
      role: "STAFF",
      status: "ACTIVE",
    })

    const staffSync = await outsider.client.rpc("sync_section_installations", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_registry_keys: [FREE_KEY],
      target_new_registry_keys: [FREE_KEY],
    })

    check(
      "a STAFF member cannot record installations",
      staffSync.error?.code === "42501",
      staffSync.error?.code
    )

    // Back to an outsider before the isolation checks: STAFF is still a member,
    // so leaving the row would make RLS allow the reads below for the right
    // reason and test nothing.
    await admin
      .from("workspace_memberships")
      .delete()
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", outsider.userId)

    // -----------------------------------------------------------------------
    // Tenant isolation
    // -----------------------------------------------------------------------

    const { data: foreignLibrary, error: foreignLibraryError } = await outsider.client
      .from("workspace_library_items")
      .select("variant_id")
      .eq("workspace_id", owner.workspaceId)

    check(
      "another workspace cannot see this workspace's library",
      // The error is asserted too: a query *failure* also returns no rows, and a
      // test that treats a 42501 as isolation proves nothing.
      !foreignLibraryError && (foreignLibrary ?? []).length === 0,
      { error: foreignLibraryError?.message, rows: foreignLibrary }
    )

    const { data: foreignInstalls, error: foreignInstallsError } =
      await outsider.client
        .from("section_installations")
        .select("variant_id")
        .eq("store_id", owner.storeId)

    check(
      "another workspace cannot see this store's installations",
      !foreignInstallsError && (foreignInstalls ?? []).length === 0,
      { error: foreignInstallsError?.message, rows: foreignInstalls }
    )

    // Catalogue metadata is public on purpose: the storefront marketing page
    // lists sections before anybody has an account.
    const { data: publicCatalog, error: publicCatalogError } =
      await outsider.client
        .from("marketplace_variants")
        .select("registry_key")
        .limit(1)

    check(
      "the catalogue is readable by any signed-in account",
      !publicCatalogError && (publicCatalog ?? []).length === 1,
      { error: publicCatalogError?.message, rows: publicCatalog }
    )

    // -----------------------------------------------------------------------
    // Price history is kept, not overwritten
    // -----------------------------------------------------------------------

    const activeBefore = promoted.find(
      (entry) => entry.variantId === premiumVariantId
    )

    const { data: pricesBefore } = await admin
      .from("marketplace_prices")
      .select("id")
      .eq("variant_id", premiumVariantId)

    const { error: repricingError } = await operatorClient.rpc(
      "admin_save_marketplace_variant",
      {
        p_variant_id: premiumVariantId,
        p_lifecycle: "PUBLISHED",
        p_entitlement_type: "FREE",
        p_currency: "USD",
        p_amount_minor: 0,
      }
    )

    const { data: prices, error: pricesError } = await admin
      .from("marketplace_prices")
      .select("id, entitlement_type, active, active_to")
      .eq("variant_id", premiumVariantId)

    const afterPriceRows = prices ?? []
    const addedRows = afterPriceRows.filter(
      (row) => !(pricesBefore ?? []).some((before) => before.id === row.id)
    )

    check(
      "changing access appends exactly one price row",
      !repricingError &&
        !pricesError &&
        addedRows.length === 1 &&
        afterPriceRows.length === (pricesBefore ?? []).length + 1,
      { added: addedRows.length, total: afterPriceRows.length }
    )

    check(
      "exactly one price is in force, and it is the new one",
      afterPriceRows.filter((row) => row.active).length === 1 &&
        addedRows[0]?.active === true,
      afterPriceRows
    )

    check(
      "the price it replaced is closed with a timestamp, not deleted",
      afterPriceRows.some(
        (row) =>
          !row.active &&
          row.active_to !== null &&
          row.id === activeBefore?.originalActivePriceId
      ),
      afterPriceRows
    )
  } finally {
    // Put the catalogue back the way the run found it: delete the price rows
    // this run added, then put the original price back in force. Calling the
    // admin function instead would append yet another row every run.
    for (const entry of promoted) {
      const { data: current } = await admin
        .from("marketplace_prices")
        .select("id")
        .eq("variant_id", entry.variantId)

      const added = (current ?? [])
        .map((row) => row.id)
        .filter((id) => !entry.originalPriceIds.includes(id))

      if (added.length > 0) {
        await admin.from("marketplace_prices").delete().in("id", added)
      }

      if (entry.originalActivePriceId) {
        await admin
          .from("marketplace_prices")
          .update({ active: true, active_to: null })
          .eq("id", entry.originalActivePriceId)
      }
    }

    if (versionedVariantId) {
      await admin.from("marketplace_variants").delete().eq("id", versionedVariantId)
    }

    for (const fixture of [owner, outsider]) {
      if (!fixture) continue

      await admin
        .from("entitlement_grants")
        .delete()
        .eq("workspace_id", fixture.workspaceId)

      // Cascades memberships, stores, pages, library rows and installations.
      await admin.from("workspaces").delete().eq("id", fixture.workspaceId)

      await admin.auth.admin.deleteUser(fixture.userId)
    }

    if (operatorUserId) {
      await admin.from("platform_admins").delete().eq("user_id", operatorUserId)
      await admin.auth.admin.deleteUser(operatorUserId)
    }
  }

  console.log()
  finish("marketplace")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
