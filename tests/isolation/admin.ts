/**
 * The platform-operator surface.
 *
 * Two things are being tested, and the second matters more than the first: that
 * an operator can configure a plan, and that nobody else can. Every admin
 * function is reachable by a signed-in user - the panel is only a caller - so the
 * guard inside each one is the boundary, and a test that only proved the happy
 * path would prove nothing about it.
 *
 *   pnpm test:admin
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "admin-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string, slug: string): Promise<Fixture> {
  const email = `admin-${name}-${RUN_ID}@example.com`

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

  await client.auth.signInWithPassword({ email, password: PASSWORD })

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    { workspace_name: `${name} Workspace`, workspace_slug: `${slug}-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

async function main() {
  console.log(`Platform admin test (${config.target})\n`)

  let operator: Fixture | undefined
  let outsider: Fixture | undefined
  let freePlanId: string | undefined
  let originalEntitlement: unknown

  try {
    operator = await createFixture("operator", "operator")
    outsider = await createFixture("outsider", "outsider")

    const { data: freePlan } = await admin
      .from("plans")
      .select("id")
      .eq("key", "FREE")
      .single()

    freePlanId = freePlan?.id

    // -----------------------------------------------------------------------
    // Before the grant
    // -----------------------------------------------------------------------

    const { data: isAdmin } = await outsider.client.rpc("is_platform_admin")

    check("a normal account is not a platform admin", isAdmin === false, isAdmin)

    const { data: visibleAdmins } = await outsider.client
      .from("platform_admins")
      .select("user_id")

    check(
      "a normal account cannot see who the operators are",
      (visibleAdmins ?? []).length === 0,
      visibleAdmins
    )

    const { error: unauthorisedSave } = await outsider.client.rpc("admin_save_plan", {
      p_plan_id: freePlanId,
      p_name: "Hijacked",
      p_description: "",
      p_sort_order: 10,
      p_prices: [{ currency: "USD", interval: "MONTHLY", amountMinor: 0 }],
      p_entitlements: { "stores.max": 99 },
    })

    check(
      "a normal account cannot edit a plan",
      unauthorisedSave?.code === "42501",
      { code: unauthorisedSave?.code, message: unauthorisedSave?.message }
    )

    const { error: unauthorisedCount } = await outsider.client.rpc(
      "count_withheld_orders"
    )

    check(
      "a normal account cannot read platform-wide figures",
      unauthorisedCount?.code === "42501",
      unauthorisedCount?.code
    )

    // -----------------------------------------------------------------------
    // After the grant
    // -----------------------------------------------------------------------

    const { error: grantError } = await admin.from("platform_admins").insert({
      user_id: operator.userId,
      email: `admin-operator-${RUN_ID}@example.com`,
      note: "test",
    })

    check("an operator can be granted", !grantError, grantError?.message)

    const { data: nowAdmin } = await operator.client.rpc("is_platform_admin")

    check("the grant takes effect immediately", nowAdmin === true, nowAdmin)

    const { data: versionBefore } = await admin
      .from("plan_versions")
      .select("id, version")
      .eq("plan_id", freePlanId ?? "")
      .order("version", { ascending: false })
      .limit(1)
      .single()

    const { data: entitlementBefore } = await admin
      .from("plan_entitlements")
      .select("value")
      .eq("plan_version_id", versionBefore?.id ?? "")
      .eq("feature_key", "orders.monthly")
      .single()

    originalEntitlement = entitlementBefore?.value

    const { data: newVersionId, error: saveError } = await operator.client.rpc(
      "admin_save_plan",
      {
        p_plan_id: freePlanId,
        p_name: "Free",
        p_description: "Launched from the test suite.",
        p_sort_order: 10,
        p_prices: [{ currency: "USD", interval: "MONTHLY", amountMinor: 500 }],
        p_entitlements: { "stores.max": 2, "orders.monthly": 7 },
        p_apply_to_subscribers: true,
      }
    )

    check(
      "an operator can save a plan",
      !saveError && typeof newVersionId === "string",
      { error: saveError?.message, id: newVersionId }
    )

    // A new version, never an edit of the old one: a subscription names the
    // version it agreed to, and rewriting that would rewrite everyone's terms.
    const { data: versionAfter } = await admin
      .from("plan_versions")
      .select("id, version, lifecycle")
      .eq("plan_id", freePlanId ?? "")
      .order("version", { ascending: false })
      .limit(1)
      .single()

    check(
      "saving publishes a new version rather than editing the old one",
      versionAfter?.id === newVersionId &&
        versionAfter?.version === (versionBefore?.version ?? 0) + 1 &&
        versionAfter?.lifecycle === "PUBLISHED",
      { before: versionBefore?.version, after: versionAfter?.version }
    )

    const { data: keptVersion } = await admin
      .from("plan_versions")
      .select("id, lifecycle")
      .eq("id", versionBefore?.id ?? "")
      .single()

    check(
      "the previous version is kept and never retired",
      keptVersion?.lifecycle === "PUBLISHED",
      keptVersion
    )

    const { data: newPrice } = await admin
      .from("plan_prices")
      .select("amount_minor, interval")
      .eq("plan_version_id", newVersionId ?? "")
      .eq("interval", "MONTHLY")
      .single()

    check(
      "the price is written to the new version",
      newPrice?.amount_minor === 500,
      newPrice
    )

    const { data: newEntitlement } = await admin
      .from("plan_entitlements")
      .select("value")
      .eq("plan_version_id", newVersionId ?? "")
      .eq("feature_key", "orders.monthly")
      .single()

    check(
      "the limit is written to the new version",
      newEntitlement?.value === 7,
      newEntitlement
    )

    const { data: movedSubscription } = await admin
      .from("subscriptions")
      .select("plan_version_id")
      .eq("workspace_id", outsider.workspaceId)
      .single()

    check(
      "existing workspaces are moved onto the new version",
      movedSubscription?.plan_version_id === newVersionId,
      movedSubscription
    )

    // -----------------------------------------------------------------------
    // The audit trail
    // -----------------------------------------------------------------------

    const { data: auditRows } = await admin
      .from("platform_audit_log")
      .select("action, actor_id, target_id, details")
      .eq("action", "plan.saved")
      .order("created_at", { ascending: false })
      .limit(1)

    const audit = auditRows?.[0]

    check(
      "the change is recorded with who did it and what changed",
      audit?.actor_id === operator.userId &&
        audit?.target_id === freePlanId &&
        (audit?.details as { version?: number } | undefined)?.version ===
          versionAfter?.version,
      audit
    )

    // Append-only by trigger. An audit log that can be edited is a record of what
    // somebody was willing to leave behind.
    const { error: updateAuditError } = await admin
      .from("platform_audit_log")
      .update({ action: "tampered" })
      .eq("action", "plan.saved")

    check(
      "the audit log cannot be edited",
      Boolean(updateAuditError),
      updateAuditError?.code ?? updateAuditError?.message
    )

    const { error: deleteAuditError } = await admin
      .from("platform_audit_log")
      .delete()
      .eq("action", "plan.saved")

    check(
      "the audit log cannot be deleted",
      Boolean(deleteAuditError),
      deleteAuditError?.code ?? deleteAuditError?.message
    )

    // -----------------------------------------------------------------------
    // Revoking
    // -----------------------------------------------------------------------

    await admin
      .from("platform_admins")
      .update({ revoked_at: new Date().toISOString() })
      .eq("user_id", operator.userId)

    const { data: afterRevoke } = await operator.client.rpc("is_platform_admin")

    check("a revoked operator is no longer one", afterRevoke === false, afterRevoke)

    const { error: revokedSaveError } = await operator.client.rpc("admin_save_plan", {
      p_plan_id: freePlanId,
      p_name: "Free again",
      p_description: "",
      p_sort_order: 10,
      p_prices: [{ currency: "USD", interval: "MONTHLY", amountMinor: 0 }],
      p_entitlements: { "stores.max": 1 },
    })

    check(
      "a revoked operator cannot edit a plan",
      revokedSaveError?.code === "42501",
      revokedSaveError?.code
    )

    // The validation the function does before it writes anything.
    await admin
      .from("platform_admins")
      .update({ revoked_at: null })
      .eq("user_id", operator.userId)

    const { error: badPriceError } = await operator.client.rpc("admin_save_plan", {
      p_plan_id: freePlanId,
      p_name: "Free",
      p_description: "",
      p_sort_order: 10,
      p_prices: [{ currency: "USD", interval: "MONTHLY", amountMinor: -100 }],
      p_entitlements: { "stores.max": 1 },
    })

    check(
      "a negative price is refused",
      badPriceError?.code === "22023",
      { code: badPriceError?.code, message: badPriceError?.message }
    )

    const { error: noPriceError } = await operator.client.rpc("admin_save_plan", {
      p_plan_id: freePlanId,
      p_name: "Free",
      p_description: "",
      p_sort_order: 10,
      p_prices: [],
      p_entitlements: { "stores.max": 1 },
    })

    check(
      "a plan with no price is refused",
      noPriceError?.code === "22023",
      noPriceError?.code
    )

    // -----------------------------------------------------------------------
    // Putting the catalogue back
    // -----------------------------------------------------------------------
    // The suite edits the FREE plan that every other fixture in the project is
    // created on. Leaving it at $5 with a two-store limit would break the next
    // suite to run, which is the sort of failure that wastes an afternoon.
    const { error: restoreError } = await operator.client.rpc("admin_save_plan", {
      p_plan_id: freePlanId,
      p_name: "Free",
      p_description: "Launch a single storefront and validate the idea.",
      p_sort_order: 10,
      p_prices: [
        { currency: "USD", interval: "MONTHLY", amountMinor: 0 },
        { currency: "USD", interval: "YEARLY", amountMinor: 0 },
      ],
      p_entitlements: {
        "stores.max": 1,
        "orders.monthly": originalEntitlement ?? 50,
        "products.max": 1,
        "team.members": 1,
        "storage.bytes": 104857600,
        "media.max_file_bytes": 5242880,
        "analytics.basic": false,
        "analytics.advanced": false,
        "domains.custom": false,
        "integrations.meta_conversion": false,
        "sections.plan_included": 0,
        "support.priority": false,
      },
      p_apply_to_subscribers: true,
    })

    check(
      "the FREE plan is restored to its seeded shape",
      !restoreError,
      restoreError?.message
    )
  } finally {
    if (freePlanId) {
      // Only the older versions go, and their prices cascade with them. Deleting
      // the prices separately took out the ones the restore had just written,
      // leaving the FREE plan with a version and no price - which is a stranger
      // state to leave the catalogue in than an extra version would have been.
      const versions =
        (await admin.from("plan_versions").select("id").eq("plan_id", freePlanId))
          .data ?? []

      for (const version of versions.slice(0, Math.max(versions.length - 1, 0))) {
        await admin.from("plan_versions").delete().eq("id", version.id)
      }
    }

    for (const fixture of [operator, outsider]) {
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
  finish("admin")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
