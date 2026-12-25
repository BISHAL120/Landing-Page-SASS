/**
 * The platform-operator surface.
 *
 * Two things are being tested, and the second matters more than the first: that
 * an operator can configure a plan, and that nobody else can. Every admin
 * function is reachable by a signed-in user - the panel is only a caller - so the
 * guard inside each one is the boundary, and a test that only proved the happy
 * path would prove nothing about it.
 *
 *   pnpm legacy:admin
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "admin-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

// A client that never signs in, standing in for a shopper asking for a storefront.
const shopper = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

/** The public resolver's answer for a fixture's platform subdomain. */
async function resolveStorefront(subdomain: string) {
  const { data, error } = await shopper.rpc("resolve_storefront", {
    request_hostname: `${subdomain}.${PLATFORM_DOMAIN}`,
  })

  return { rows: data ?? [], error: error?.code }
}

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
  subdomain: string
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

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in ${name}: ${signInError.message}`)
  }

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    { workspace_name: `${name} Workspace`, workspace_slug: `${slug}-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  // Every fixture gets a store, because suspension has to be tested against
  // something a merchant can actually lose: a live storefront.
  const subdomain = `${name}-${RUN_ID}`

  const { data: store, error: storeError } = await client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: subdomain,
    store_currency: "USD",
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  return {
    userId: created.user.id,
    client,
    workspaceId: workspace.id,
    storeId: store.id,
    subdomain,
  }
}

async function main() {
  console.log(`Platform admin test (${config.target})\n`)

  let operator: Fixture | undefined
  let outsider: Fixture | undefined
  let secondOperator: Fixture | undefined
  let freePlanId: string | undefined
  // Snapshots of the seeded FREE plan, so `finally` restores it exactly rather
  // than leaving whatever the run last wrote behind.
  let originalPlan:
    | { name: string; description: string | null; sort_order: number }
    | undefined
  let originalVersionId: string | undefined
  const outboxEventIds: string[] = []

  try {
    operator = await createFixture("operator", "operator")
    outsider = await createFixture("outsider", "outsider")
    // A second operator, because the interesting case is suspending one: the
    // suspended account cannot lift its own suspension, so somebody else must.
    secondOperator = await createFixture("operator2", "operator2")

    const { data: freePlan } = await admin
      .from("plans")
      .select("id")
      .eq("key", "FREE")
      .single()

    freePlanId = freePlan?.id

    if (!freePlanId) {
      throw new Error("the seeded FREE plan is missing")
    }

    const { data: seededPlan } = await admin
      .from("plans")
      .select("name, description, sort_order")
      .eq("id", freePlanId)
      .single()

    const { data: seededVersion } = await admin
      .from("plan_versions")
      .select("id")
      .eq("plan_id", freePlanId)
      .order("version", { ascending: false })
      .limit(1)
      .single()

    if (!seededPlan || !seededVersion) {
      throw new Error("the seeded FREE plan has no version")
    }

    originalPlan = seededPlan
    originalVersionId = seededVersion.id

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

    const { error: grantError } = await admin.from("platform_admins").insert([
      {
        user_id: operator.userId,
        email: `admin-operator-${RUN_ID}@example.com`,
        note: "test",
      },
      {
        user_id: secondOperator.userId,
        email: `admin-operator2-${RUN_ID}@example.com`,
        note: "test",
      },
    ])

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

    // And it has to reach the workspaces already on the plan. Their counters
    // were snapshotted from the old version, so without a refresh the operator
    // sees the new limit while the merchant stays capped at the old one.
    const { data: refreshedLimit } = await outsider.client.rpc("get_usage", {
      target_workspace_id: outsider.workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "a plan change reaches an existing workspace's limit",
      refreshedLimit?.[0]?.hard_limit === 2,
      refreshedLimit?.[0]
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
    // created on. The version is deliberately NOT re-saved: a re-save publishes
    // yet another version, so the seeded catalogue would drift one version
    // further every run. Instead the subscription is pointed back at the seeded
    // version, and `finally` deletes the versions this run created.
    const { error: restoreError } = await admin
      .from("subscriptions")
      .update({ plan_version_id: originalVersionId })
      .eq("workspace_id", outsider.workspaceId)

    const { data: restoredSubscription } = await admin
      .from("subscriptions")
      .select("plan_version_id")
      .eq("workspace_id", outsider.workspaceId)
      .single()

    check(
      "the FREE plan subscription is back on the seeded version",
      !restoreError && restoredSubscription?.plan_version_id === originalVersionId,
      { error: restoreError?.message, restoredSubscription }
    )

    // -----------------------------------------------------------------------
    // Publish the fixture store, so a suspension has something to take away
    // -----------------------------------------------------------------------
    // The fixture's store is an empty DRAFT. Without a live storefront the
    // "closed" checks below would pass for the wrong reason.

    const { data: savedRevision, error: draftError } = await outsider.client.rpc(
      "save_page_draft",
      {
        target_workspace_id: outsider.workspaceId,
        target_store_id: outsider.storeId,
        page_document: {
          schemaVersion: 1,
          sections: [
            {
              instanceId: "sec_admin",
              component: "hero",
              variant: "split",
              version: 1,
              props: {},
            },
          ],
        },
        expected_revision: 0,
        document_schema_version: 1,
      }
    )

    const { error: publishError } = await outsider.client.rpc("publish_page", {
      target_workspace_id: outsider.workspaceId,
      target_store_id: outsider.storeId,
      expected_revision: savedRevision ?? 0,
    })

    const liveBefore = await resolveStorefront(outsider.subdomain)

    check(
      "the fixture store is live before any suspension",
      !draftError && !publishError && !liveBefore.error && liveBefore.rows.length === 1,
      {
        draftError: draftError?.message,
        publishError: publishError?.message,
        live: liveBefore,
      }
    )

    // -----------------------------------------------------------------------
    // Suspending a workspace
    // -----------------------------------------------------------------------

    const { error: memberSuspendError } = await outsider.client.rpc(
      "admin_suspend_workspace",
      { p_workspace_id: outsider.workspaceId, p_reason: "not mine to do" }
    )

    check(
      "a member cannot suspend their own workspace",
      memberSuspendError?.code === "42501",
      memberSuspendError?.code
    )

    const { data: directStatusWrite, error: directStatusError } =
      await outsider.client
        .from("workspaces")
        .update({ status: "SUSPENDED" })
        .eq("id", outsider.workspaceId)
        .select()

    check(
      "a member cannot write workspaces.status directly",
      Boolean(directStatusError) || (directStatusWrite ?? []).length === 0,
      { error: directStatusError?.code, rows: directStatusWrite }
    )

    const { error: suspendError } = await operator.client.rpc(
      "admin_suspend_workspace",
      { p_workspace_id: outsider.workspaceId, p_reason: "chargeback investigation" }
    )

    check("an operator can suspend a workspace", !suspendError, suspendError?.message)

    const { data: suspendedRow } = await admin
      .from("workspaces")
      .select("status, suspended_reason, suspended_at")
      .eq("id", outsider.workspaceId)
      .single()

    check(
      "the suspension is recorded with its reason",
      suspendedRow?.status === "SUSPENDED" &&
        suspendedRow?.suspended_reason === "chargeback investigation" &&
        typeof suspendedRow?.suspended_at === "string",
      suspendedRow
    )

    const {
      data: membershipWhileSuspended,
      error: membershipWhileSuspendedError,
    } = await outsider.client
      .from("workspace_memberships")
      .select("workspace_id")
      .eq("workspace_id", outsider.workspaceId)

    const {
      data: workspaceWhileSuspended,
      error: workspaceWhileSuspendedError,
    } = await outsider.client
      .from("workspaces")
      .select("id")
      .eq("id", outsider.workspaceId)

    // Asserting the query succeeded as well as returning nothing: a request that
    // failed with 42501 also returns no rows, and must not read as containment.
    check(
      "a suspended workspace is invisible to its own members",
      !membershipWhileSuspendedError &&
        !workspaceWhileSuspendedError &&
        (membershipWhileSuspended ?? []).length === 0 &&
        (workspaceWhileSuspended ?? []).length === 0,
      {
        membershipError: membershipWhileSuspendedError?.message,
        workspaceError: workspaceWhileSuspendedError?.message,
        membership: membershipWhileSuspended,
        workspace: workspaceWhileSuspended,
      }
    )

    const { data: accessState } = await outsider.client.rpc(
      "workspace_access_state",
      { p_slug: `outsider-${RUN_ID}` }
    )

    check(
      "but its members are told why",
      accessState?.[0]?.status === "SUSPENDED" &&
        accessState?.[0]?.suspended_reason === "chargeback investigation",
      accessState
    )

    // The workspace-agnostic entry point has no slug to ask about, so it needs
    // the list. It must only ever include the caller's own workspaces.
    const { data: suspendedList } = await outsider.client.rpc(
      "workspace_suspensions"
    )

    const { data: strangersList } = await operator.client.rpc(
      "workspace_suspensions"
    )

    check(
      "a suspended workspace is listed for its members and nobody else",
      (suspendedList ?? []).length === 1 &&
        suspendedList?.[0]?.slug === `outsider-${RUN_ID}` &&
        suspendedList?.[0]?.suspended_reason === "chargeback investigation" &&
        (strangersList ?? []).length === 0,
      { suspendedList, strangersList }
    )

    const liveWhileSuspended = await resolveStorefront(outsider.subdomain)

    check(
      "a suspended workspace's storefront is closed",
      !liveWhileSuspended.error && liveWhileSuspended.rows.length === 0,
      liveWhileSuspended
    )

    const { error: reactivateError } = await operator.client.rpc(
      "admin_reactivate_workspace",
      { p_workspace_id: outsider.workspaceId, p_reason: "chargeback resolved" }
    )

    const {
      data: reactivatedMembership,
      error: reactivatedMembershipError,
    } = await outsider.client
      .from("workspace_memberships")
      .select("workspace_id")
      .eq("workspace_id", outsider.workspaceId)

    const liveAfterReactivate = await resolveStorefront(outsider.subdomain)

    check(
      "reactivating restores the workspace and its storefront",
      !reactivateError &&
        !reactivatedMembershipError &&
        (reactivatedMembership ?? []).length === 1 &&
        !liveAfterReactivate.error &&
        liveAfterReactivate.rows.length === 1,
      {
        error: reactivateError?.message,
        membershipError: reactivatedMembershipError?.message,
        membership: reactivatedMembership,
        live: liveAfterReactivate,
      }
    )

    const { data: clearedRow } = await admin
      .from("workspaces")
      .select("status, suspended_reason, suspended_at")
      .eq("id", outsider.workspaceId)
      .single()

    check(
      "reactivating clears the reason as well as the status",
      clearedRow?.status === "ACTIVE" &&
        clearedRow?.suspended_reason === null &&
        clearedRow?.suspended_at === null,
      clearedRow
    )

    // -----------------------------------------------------------------------
    // Suspending a store, which the merchant must not be able to undo
    // -----------------------------------------------------------------------

    const { error: suspendStoreError } = await operator.client.rpc(
      "admin_suspend_store",
      { p_store_id: outsider.storeId, p_reason: "counterfeit product" }
    )

    const liveWithStoreSuspended = await resolveStorefront(outsider.subdomain)

    check(
      "an operator can suspend a store, and its storefront closes",
      !suspendStoreError &&
        !liveWithStoreSuspended.error &&
        liveWithStoreSuspended.rows.length === 0,
      {
        error: suspendStoreError?.message,
        live: liveWithStoreSuspended,
      }
    )

    // Update is granted per column on `stores`, and `status` is not one of them.
    const { error: directStoreFlipError } = await outsider.client
      .from("stores")
      .update({ status: "PUBLISHED" })
      .eq("id", outsider.storeId)

    const { data: storeAfterFlip } = await admin
      .from("stores")
      .select("status")
      .eq("id", outsider.storeId)
      .single()

    check(
      "a merchant cannot lift a store suspension",
      Boolean(directStoreFlipError) && storeAfterFlip?.status === "SUSPENDED",
      { error: directStoreFlipError?.code, status: storeAfterFlip?.status }
    )

    // Neither can the publish button: publish_page promotes only DRAFT and
    // UNPUBLISHED, so a suspension outranks it.
    const { data: revisionTwo } = await outsider.client.rpc("save_page_draft", {
      target_workspace_id: outsider.workspaceId,
      target_store_id: outsider.storeId,
      page_document: {
        schemaVersion: 1,
        sections: [
          {
            instanceId: "sec_admin",
            component: "hero",
            variant: "split",
            version: 1,
            props: { heading: "Changed" },
          },
        ],
      },
      expected_revision: savedRevision ?? 1,
      document_schema_version: 1,
    })

    await outsider.client.rpc("publish_page", {
      target_workspace_id: outsider.workspaceId,
      target_store_id: outsider.storeId,
      expected_revision: revisionTwo ?? (savedRevision ?? 1),
    })

    const { data: storeAfterPublish } = await admin
      .from("stores")
      .select("status")
      .eq("id", outsider.storeId)
      .single()

    check(
      "publishing does not lift a store suspension",
      storeAfterPublish?.status === "SUSPENDED",
      storeAfterPublish
    )

    const { error: reactivateStoreError } = await operator.client.rpc(
      "admin_reactivate_store",
      { p_store_id: outsider.storeId, p_reason: "listing removed" }
    )

    const { data: storeAfterReactivate } = await admin
      .from("stores")
      .select("status")
      .eq("id", outsider.storeId)
      .single()

    const liveAfterStoreReactivate = await resolveStorefront(outsider.subdomain)

    check(
      "reactivating a store puts it back on the air",
      !reactivateStoreError &&
        storeAfterReactivate?.status === "PUBLISHED" &&
        !liveAfterStoreReactivate.error &&
        liveAfterStoreReactivate.rows.length === 1,
      {
        error: reactivateStoreError?.message,
        status: storeAfterReactivate?.status,
        live: liveAfterStoreReactivate,
      }
    )

    // -----------------------------------------------------------------------
    // Suspending an account
    // -----------------------------------------------------------------------

    const { error: suspendProfileError } = await operator.client.rpc(
      "admin_suspend_profile",
      { p_user_id: outsider.userId, p_reason: "abusive behaviour" }
    )

    const {
      data: membershipsWhileSuspended,
      error: membershipsWhileSuspendedError,
    } = await outsider.client.from("workspace_memberships").select("workspace_id")

    check(
      "a suspended account loses every workspace",
      !suspendProfileError &&
        !membershipsWhileSuspendedError &&
        (membershipsWhileSuspended ?? []).length === 0,
      {
        error: suspendProfileError?.message,
        membershipError: membershipsWhileSuspendedError?.message,
        memberships: membershipsWhileSuspended,
      }
    )

    const { error: reactivateProfileError } = await operator.client.rpc(
      "admin_reactivate_profile",
      { p_user_id: outsider.userId, p_reason: "appeal upheld" }
    )

    const { data: membershipsAfterReactivate } = await outsider.client
      .from("workspace_memberships")
      .select("workspace_id")

    check(
      "reactivating an account restores it",
      !reactivateProfileError && (membershipsAfterReactivate ?? []).length === 1,
      {
        error: reactivateProfileError?.message,
        memberships: membershipsAfterReactivate,
      }
    )

    // An operator is not above this: a suspended operator is not an operator, and
    // therefore cannot let themselves back in.
    const { error: suspendOperatorError } = await operator.client.rpc(
      "admin_suspend_profile",
      { p_user_id: secondOperator.userId, p_reason: "under review" }
    )

    const { data: suspendedOperatorIsAdmin } =
      await secondOperator.client.rpc("is_platform_admin")

    const { error: selfRestoreError } = await secondOperator.client.rpc(
      "admin_reactivate_profile",
      { p_user_id: secondOperator.userId, p_reason: "let me back in" }
    )

    check(
      "a suspended operator is not an operator, and cannot undo it",
      !suspendOperatorError &&
        suspendedOperatorIsAdmin === false &&
        selfRestoreError?.code === "42501",
      { isAdmin: suspendedOperatorIsAdmin, selfRestore: selfRestoreError?.code }
    )

    const { error: restoreOperatorError } = await operator.client.rpc(
      "admin_reactivate_profile",
      { p_user_id: secondOperator.userId, p_reason: "review complete" }
    )

    check(
      "another operator can restore them",
      !restoreOperatorError,
      restoreOperatorError?.message
    )

    // -----------------------------------------------------------------------
    // Feature grants
    // -----------------------------------------------------------------------

    const { data: grantId, error: grantFeatureError } = await operator.client.rpc(
      "admin_grant_feature",
      {
        p_workspace_id: outsider.workspaceId,
        p_feature_key: "analytics.basic",
        p_value: true,
        p_reason: "support gesture",
      }
    )

    const { data: entitlementWhileGranted } = await outsider.client.rpc(
      "get_entitlement",
      {
        target_workspace_id: outsider.workspaceId,
        target_feature_key: "analytics.basic",
      }
    )

    check(
      "a grant overrides the plan",
      !grantFeatureError &&
        typeof grantId === "string" &&
        entitlementWhileGranted?.[0]?.granted === true &&
        entitlementWhileGranted?.[0]?.source === "GRANT" &&
        entitlementWhileGranted?.[0]?.value === true,
      { error: grantFeatureError?.message, entitlement: entitlementWhileGranted }
    )

    const { error: revokeFeatureError } = await operator.client.rpc(
      "admin_revoke_feature",
      {
        p_workspace_id: outsider.workspaceId,
        p_feature_key: "analytics.basic",
        p_reason: "gesture over",
      }
    )

    const { data: entitlementAfterRevoke } = await outsider.client.rpc(
      "get_entitlement",
      {
        target_workspace_id: outsider.workspaceId,
        target_feature_key: "analytics.basic",
      }
    )

    check(
      "revoking a grant falls back to the plan",
      !revokeFeatureError &&
        entitlementAfterRevoke?.[0]?.source === "PLAN" &&
        entitlementAfterRevoke?.[0]?.value === false,
      { error: revokeFeatureError?.message, entitlement: entitlementAfterRevoke }
    )

    const { error: wrongTypeError } = await operator.client.rpc("admin_grant_feature", {
      p_workspace_id: outsider.workspaceId,
      p_feature_key: "analytics.basic",
      p_value: 5,
      p_reason: "wrong type",
    })

    const { error: noReasonError } = await operator.client.rpc("admin_grant_feature", {
      p_workspace_id: outsider.workspaceId,
      p_feature_key: "analytics.basic",
      p_value: true,
      p_reason: "   ",
    })

    const { error: unknownFeatureError } = await operator.client.rpc(
      "admin_grant_feature",
      {
        p_workspace_id: outsider.workspaceId,
        p_feature_key: "nope.nope",
        p_value: true,
        p_reason: "unknown feature",
      }
    )

    check(
      "a grant must match the feature's type, exist, and carry a reason",
      wrongTypeError?.code === "22023" &&
        noReasonError?.code === "22023" &&
        unknownFeatureError?.code === "22023",
      {
        wrongType: wrongTypeError?.code,
        noReason: noReasonError?.code,
        unknownFeature: unknownFeatureError?.code,
      }
    )

    // "Unlimited" is JSON null, and PostgREST decodes a JSON null *argument* to
    // SQL NULL - so the grant must tolerate the SQL NULL that arrives and read
    // back as unlimited, or the control on the operator screen is dead.
    const { error: unlimitedGrantError } = await operator.client.rpc(
      "admin_grant_feature",
      {
        p_workspace_id: outsider.workspaceId,
        p_feature_key: "orders.monthly",
        p_value: null,
        p_reason: "goodwill",
      }
    )

    const { data: unlimitedEntitlement } = await outsider.client.rpc(
      "get_entitlement",
      {
        target_workspace_id: outsider.workspaceId,
        target_feature_key: "orders.monthly",
      }
    )

    const { data: unlimitedLimit } = await outsider.client.rpc("get_limit", {
      target_workspace_id: outsider.workspaceId,
      target_resource_key: "orders.monthly",
    })

    const { data: unlimitedUsable } = await outsider.client.rpc(
      "can_use_feature",
      {
        target_workspace_id: outsider.workspaceId,
        target_feature_key: "orders.monthly",
      }
    )

    check(
      "an unlimited grant reads back as unlimited, not as a failure",
      !unlimitedGrantError &&
        unlimitedEntitlement?.[0]?.granted === true &&
        unlimitedEntitlement?.[0]?.source === "GRANT" &&
        unlimitedEntitlement?.[0]?.value === null &&
        unlimitedLimit === null &&
        unlimitedUsable === true,
      {
        error: unlimitedGrantError?.message,
        entitlement: unlimitedEntitlement,
        limit: unlimitedLimit,
        usable: unlimitedUsable,
      }
    )

    // Unlimited is only meaningful for a numeric feature.
    const { error: unlimitedBooleanError } = await operator.client.rpc(
      "admin_grant_feature",
      {
        p_workspace_id: outsider.workspaceId,
        p_feature_key: "analytics.advanced",
        p_value: null,
        p_reason: "nonsense",
      }
    )

    check(
      "only a numeric feature can be granted as unlimited",
      unlimitedBooleanError?.code === "22023",
      unlimitedBooleanError?.code
    )

    // The plan writer must store the JSON null rather than converting it to SQL
    // NULL against a `jsonb not null` column - re-saving the seeded PREMIUM plan
    // (which has two unlimited entitlements) must not fail.
    const { error: unlimitedPlanError } = await operator.client.rpc(
      "admin_save_plan",
      {
        p_plan_id: freePlanId,
        p_name: "Free",
        p_description: "",
        p_sort_order: 10,
        p_prices: [{ currency: "USD", interval: "MONTHLY", amountMinor: 0 }],
        p_entitlements: { "orders.monthly": null, "stores.max": 1 },
        p_apply_to_subscribers: false,
      }
    )

    check(
      "a plan with an unlimited entitlement can be saved",
      !unlimitedPlanError,
      unlimitedPlanError?.message
    )

    // -----------------------------------------------------------------------
    // Retrying failed work
    // -----------------------------------------------------------------------

    const { data: deadLetter, error: deadLetterError } = await admin
      .from("tenant_outbox_events")
      .insert({
        workspace_id: outsider.workspaceId,
        topic: "order.paid",
        payload: { orderId: "00000000-0000-0000-0000-000000000000" },
        idempotency_key: `admin-test-dead-${RUN_ID}`,
        status: "DEAD_LETTER",
        attempts: 5,
        last_error: "No recipients in this workspace",
      })
      .select("id")
      .single()

    if (!deadLetter?.id) {
      throw new Error(
        `could not seed a dead-letter job: ${deadLetterError?.message}`
      )
    }

    outboxEventIds.push(deadLetter.id)

    const { error: retryError } = await operator.client.rpc(
      "admin_retry_outbox_event",
      { p_event_id: deadLetter.id, p_reason: "mailbox rebuilt" }
    )

    const { data: afterRetry } = await admin
      .from("tenant_outbox_events")
      .select("status, attempts, last_error")
      .eq("id", deadLetter?.id ?? "")
      .single()

    check(
      "a dead-lettered job can be requeued with its full retry budget",
      !deadLetterError &&
        !retryError &&
        afterRetry?.status === "PENDING" &&
        afterRetry?.attempts === 0 &&
        afterRetry?.last_error === null,
      {
        retryError: retryError?.message,
        afterRetry,
      }
    )

    const { error: secondRetryError } = await operator.client.rpc(
      "admin_retry_outbox_event",
      { p_event_id: deadLetter.id, p_reason: "again" }
    )

    check(
      "an already-queued job cannot be retried again",
      secondRetryError?.code === "22023",
      secondRetryError?.code
    )

    const { data: delivered, error: deliveredError } = await admin
      .from("tenant_outbox_events")
      .insert({
        workspace_id: outsider.workspaceId,
        topic: "order.paid",
        payload: {},
        idempotency_key: `admin-test-delivered-${RUN_ID}`,
        status: "DELIVERED",
        delivered_at: new Date().toISOString(),
      })
      .select("id")
      .single()

    if (!delivered?.id) {
      throw new Error(
        `could not seed a delivered job: ${deliveredError?.message}`
      )
    }

    outboxEventIds.push(delivered.id)

    const { error: deliveredRetryError } = await operator.client.rpc(
      "admin_retry_outbox_event",
      { p_event_id: delivered.id, p_reason: "resend it" }
    )

    check(
      "a delivered job is not sent again",
      !deliveredError && deliveredRetryError?.code === "22023",
      { retry: deliveredRetryError?.code }
    )

    const { error: outsiderRetryError } = await outsider.client.rpc(
      "admin_retry_outbox_event",
      { p_event_id: deadLetter?.id, p_reason: "not mine to do" }
    )

    check(
      "a merchant cannot retry platform jobs",
      outsiderRetryError?.code === "42501",
      outsiderRetryError?.code
    )

    // -----------------------------------------------------------------------
    // Every one of those actions is on the record
    // -----------------------------------------------------------------------

    const { data: actionAudit } = await admin
      .from("platform_audit_log")
      .select("action, actor_id, target_id, details")
      .eq("actor_id", operator.userId)
      .in("action", [
        "workspace.suspended",
        "workspace.reactivated",
        "store.suspended",
        "store.reactivated",
        "profile.suspended",
        "profile.reactivated",
        "feature.granted",
        "feature.revoked",
        "job.retried",
      ])

    const auditedActions = new Set((actionAudit ?? []).map((row) => row.action))

    check(
      "every operator action of this slice is audited, with a reason",
      auditedActions.size === 9 &&
        (actionAudit ?? []).every(
          (row) => typeof (row.details as { reason?: unknown })?.reason === "string"
        ),
      [...auditedActions]
    )
  } finally {
    if (freePlanId && originalVersionId) {
      // The seeded version stays; only the versions this run published go, and
      // their prices and entitlements cascade with them. Any subscription still
      // pointing at a run-created version is moved back first, because
      // `subscriptions.plan_version_id` is `on delete restrict` - otherwise the
      // delete fails and silently leaves the catalogue drifted.
      const { data: versions } = await admin
        .from("plan_versions")
        .select("id")
        .eq("plan_id", freePlanId)

      const createdIds = (versions ?? [])
        .map((version) => version.id)
        .filter((id) => id !== originalVersionId)

      if (createdIds.length > 0) {
        await admin
          .from("subscriptions")
          .update({ plan_version_id: originalVersionId })
          .in("plan_version_id", createdIds)

        const { error: deleteVersionsError } = await admin
          .from("plan_versions")
          .delete()
          .in("id", createdIds)

        if (deleteVersionsError) {
          console.error(
            "[admin test] could not remove the versions this run created:",
            deleteVersionsError.message
          )
        }
      }

      if (originalPlan) {
        await admin
          .from("plans")
          .update({
            name: originalPlan.name,
            description: originalPlan.description,
            sort_order: originalPlan.sort_order,
          })
          .eq("id", freePlanId)
      }
    }

    for (const eventId of outboxEventIds) {
      await admin.from("tenant_outbox_events").delete().eq("id", eventId)
    }

    for (const fixture of [operator, outsider, secondOperator]) {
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
