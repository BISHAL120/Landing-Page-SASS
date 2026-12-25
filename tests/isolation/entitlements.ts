/**
 * Entitlement and usage-limit tests.
 *
 * Covers the parts of requirement 8 that are easy to get subtly wrong:
 * provisioning completeness, plan resolution, and the two concurrency hazards
 * that atomic usage reservation exists to prevent.
 *
 *   pnpm legacy:entitlements
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "entitlement-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `entitlement-${name}-${RUN_ID}@example.com`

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
      workspace_slug: `${name}-ent-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

async function main() {
  console.log(`Entitlement test (${config.target})\n`)

  let owner: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    owner = await createFixture("owner")
    outsider = await createFixture("outsider")

    const workspaceId = owner.workspaceId
    const client = owner.client

    // -----------------------------------------------------------------------
    // Provisioning
    // -----------------------------------------------------------------------

    const { data: subscription } = await client
      .from("subscriptions")
      .select("status, plan_version_id")
      .eq("workspace_id", workspaceId)
      .maybeSingle()

    check(
      "creating a workspace provisions an ACTIVE subscription",
      subscription?.status === "ACTIVE",
      subscription
    )

    const { data: registry } = await admin
      .from("tenant_databases")
      .select("storage_mode, provisioning_status")
      .eq("workspace_id", workspaceId)
      .maybeSingle()

    check(
      "tenant registry records SHARED storage as READY",
      registry?.storage_mode === "SHARED" &&
        registry?.provisioning_status === "READY",
      registry
    )

    const { data: periods } = await client
      .from("usage_periods")
      .select("period_start, period_end")
      .eq("workspace_id", workspaceId)

    check("exactly one usage period exists", periods?.length === 1, periods)

    // -----------------------------------------------------------------------
    // Plan resolution
    // -----------------------------------------------------------------------

    const { data: freePlan } = await admin
      .from("plans")
      .select("id, key")
      .eq("key", "FREE")
      .single()

    check(
      "the Free plan exists in the catalogue",
      freePlan?.key === "FREE",
      freePlan
    )

    const { data: storesLimit } = await client.rpc("get_limit", {
      target_workspace_id: workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "a new workspace gets the Free store limit of 1",
      storesLimit === 1,
      storesLimit
    )

    const { data: ordersLimit } = await client.rpc("get_limit", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "monthly order limit resolves to 50 on Free",
      ordersLimit === 50,
      ordersLimit
    )

    const { data: basicAnalytics } = await client.rpc("can_use_feature", {
      target_workspace_id: workspaceId,
      target_feature_key: "analytics.basic",
    })

    check(
      "Free plan does not grant basic analytics",
      basicAnalytics === false,
      basicAnalytics
    )

    const { data: customDomains } = await client.rpc("can_use_feature", {
      target_workspace_id: workspaceId,
      target_feature_key: "domains.custom",
    })

    check(
      "Free plan does not grant custom domains",
      customDomains === false,
      customDomains
    )

    // -----------------------------------------------------------------------
    // Reservation lifecycle
    // -----------------------------------------------------------------------

    const { data: reservationId, error: reserveError } = await client.rpc(
      "reserve_usage",
      {
        target_workspace_id: workspaceId,
        target_resource_key: "orders.monthly",
        amount: 3,
        idempotency_key: `lifecycle-${RUN_ID}`,
      }
    )

    check(
      "a reservation succeeds under the limit",
      !reserveError && !!reservationId,
      {
        error: reserveError?.message,
      }
    )

    const { data: afterReserve } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "reserving holds capacity without consuming it",
      afterReserve?.[0]?.reserved === 3 && afterReserve?.[0]?.used === 0,
      afterReserve?.[0]
    )

    // A repeated call with the same key must not take more capacity.
    const { data: repeatedId } = await client.rpc("reserve_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
      amount: 3,
      idempotency_key: `lifecycle-${RUN_ID}`,
    })

    const { data: afterRepeat } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "a retried reservation returns the same id without double-charging",
      repeatedId === reservationId && afterRepeat?.[0]?.reserved === 3,
      { repeatedId, reservationId, usage: afterRepeat?.[0] }
    )

    const { error: commitError } = await client.rpc("commit_usage", {
      reservation_id: reservationId,
      resource_id: `order-${RUN_ID}`,
    })

    const { data: afterCommit } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "committing moves reserved capacity into used",
      !commitError &&
        afterCommit?.[0]?.used === 3 &&
        afterCommit?.[0]?.reserved === 0,
      { error: commitError?.message, usage: afterCommit?.[0] }
    )

    // Committing twice must be a no-op, not a second charge.
    await client.rpc("commit_usage", { reservation_id: reservationId })

    const { data: afterDoubleCommit } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "committing twice does not consume the limit twice",
      afterDoubleCommit?.[0]?.used === 3,
      afterDoubleCommit?.[0]
    )

    // Release path.
    const { data: releaseId } = await client.rpc("reserve_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
      amount: 10,
      idempotency_key: `release-${RUN_ID}`,
    })

    await client.rpc("release_usage", { reservation_id: releaseId })

    const { data: afterRelease } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "releasing returns the held capacity",
      afterRelease?.[0]?.reserved === 0 && afterRelease?.[0]?.used === 3,
      afterRelease?.[0]
    )

    // -----------------------------------------------------------------------
    // Limits are actually enforced
    // -----------------------------------------------------------------------

    const { error: overLimitError } = await client.rpc("reserve_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
      amount: 1000,
      idempotency_key: `over-${RUN_ID}`,
    })

    check(
      "a reservation beyond the limit is refused",
      overLimitError?.code === "P0003",
      { code: overLimitError?.code, message: overLimitError?.message }
    )

    // -----------------------------------------------------------------------
    // Concurrency (requirement 8.4)
    // -----------------------------------------------------------------------
    //
    // The Free plan allows one store. Twenty simultaneous attempts to reserve
    // one must leave exactly one winner: without row locking they would all
    // read "0 used" and all succeed.

    const contenders = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        client.rpc("reserve_usage", {
          target_workspace_id: workspaceId,
          target_resource_key: "stores.max",
          amount: 1,
          idempotency_key: `race-${RUN_ID}-${index}`,
        })
      )
    )

    const winners = contenders.filter((result) => !result.error)

    check(
      "concurrent reservations cannot exceed the limit",
      winners.length === 1,
      {
        winners: winners.length,
        errors: contenders.filter((r) => r.error).length,
      }
    )

    const { data: storeUsage } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "the store counter reflects exactly one held unit",
      storeUsage?.[0]?.reserved === 1,
      storeUsage?.[0]
    )

    // -----------------------------------------------------------------------
    // Authorization
    // -----------------------------------------------------------------------

    const { error: outsiderReserveError } = await outsider.client.rpc(
      "reserve_usage",
      {
        target_workspace_id: workspaceId,
        target_resource_key: "orders.monthly",
        amount: 1,
        idempotency_key: `outsider-${RUN_ID}`,
      }
    )

    check(
      "a non-member cannot reserve usage in someone else's workspace",
      outsiderReserveError?.code === "42501",
      {
        code: outsiderReserveError?.code,
        message: outsiderReserveError?.message,
      }
    )

    const { data: outsiderUsage, error: outsiderUsageError } =
      await outsider.client.rpc("get_usage", {
        target_workspace_id: workspaceId,
        target_resource_key: "orders.monthly",
      })

    check(
      "a non-member cannot read usage for someone else's workspace",
      outsiderUsageError?.code === "42501" ||
        !outsiderUsage ||
        outsiderUsage.length === 0,
      { code: outsiderUsageError?.code, data: outsiderUsage }
    )

    const { data: outsiderLimit, error: outsiderLimitError } =
      await outsider.client.rpc("get_limit", {
        target_workspace_id: workspaceId,
        target_resource_key: "orders.monthly",
      })

    check(
      "a non-member cannot read entitlements for someone else's workspace",
      outsiderLimitError?.code === "42501" || outsiderLimit === null,
      { code: outsiderLimitError?.code, data: outsiderLimit }
    )

    // -----------------------------------------------------------------------
    // Lapsed usage period (the deferred rollover job must not block writes)
    // -----------------------------------------------------------------------
    //
    // Counters are keyed by period, so once a period ends there is no counter
    // matching `now()`. Without self-healing, every metered operation would
    // fail for existing workspaces until the scheduled rollover ran.

    const lapsedAt = new Date(Date.now() - 86_400_000).toISOString()

    await admin
      .from("usage_counters")
      .update({ period_end: lapsedAt })
      .eq("workspace_id", workspaceId)
    await admin
      .from("usage_periods")
      .update({ period_end: lapsedAt })
      .eq("workspace_id", workspaceId)

    // Reads must stay pure: a Server Component cannot write during render, so
    // this reports the reset period rather than opening one.
    const { data: lapsedRead } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "reading usage after the period lapses reports limits, not nothing",
      lapsedRead?.[0]?.hard_limit === 50,
      lapsedRead?.[0]
    )

    // --- Scenario A: the window lapsed but still starts in this month ------
    // This is what a trial or a short first period looks like. The period has
    // to be reopened in place, preserving consumption already recorded.
    const { data: afterLapseReservation, error: afterLapseError } =
      await client.rpc("reserve_usage", {
        target_workspace_id: workspaceId,
        target_resource_key: "orders.monthly",
        amount: 1,
        idempotency_key: `lapsed-${RUN_ID}`,
      })

    check(
      "reserving after the period lapses reopens it instead of failing",
      !afterLapseError && !!afterLapseReservation,
      { error: afterLapseError?.message, data: afterLapseReservation }
    )

    const { data: reopened } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "reopening the same window preserves consumption already recorded",
      reopened?.[0]?.used === 3 && reopened?.[0]?.reserved === 1,
      reopened?.[0]
    )

    const { data: afterReopenPeriods } = await client
      .from("usage_periods")
      .select("period_start, closed_at")
      .eq("workspace_id", workspaceId)

    check(
      "reopening reuses the period rather than creating a duplicate",
      afterReopenPeriods?.length === 1 &&
        afterReopenPeriods[0].closed_at === null,
      afterReopenPeriods
    )

    // --- Scenario B: a genuine month rollover ------------------------------
    // The prior period belongs to last month, so a new one must be created and
    // the old one closed.
    const lastMonthStart = new Date()
    lastMonthStart.setUTCDate(1)
    lastMonthStart.setUTCMonth(lastMonthStart.getUTCMonth() - 1)
    lastMonthStart.setUTCHours(0, 0, 0, 0)

    await admin
      .from("usage_periods")
      .update({
        period_start: lastMonthStart.toISOString(),
        period_end: lapsedAt,
        closed_at: null,
      })
      .eq("workspace_id", workspaceId)

    await admin
      .from("usage_counters")
      .update({
        period_start: lastMonthStart.toISOString(),
        period_end: lapsedAt,
      })
      .eq("workspace_id", workspaceId)

    const { error: rolloverError } = await client.rpc("reserve_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
      amount: 2,
      idempotency_key: `rollover-${RUN_ID}`,
    })

    const { data: afterRollover } = await client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check(
      "a month rollover starts a fresh counter with the new period's limit",
      !rolloverError &&
        afterRollover?.[0]?.used === 0 &&
        afterRollover?.[0]?.reserved === 2 &&
        afterRollover?.[0]?.hard_limit === 50,
      { error: rolloverError?.message, usage: afterRollover?.[0] }
    )

    const { data: rolloverPeriods } = await client
      .from("usage_periods")
      .select("period_start, closed_at")
      .eq("workspace_id", workspaceId)
      .order("period_start")

    check(
      "a month rollover closes the old period and opens exactly one new one",
      rolloverPeriods?.length === 2 &&
        rolloverPeriods[0].closed_at !== null &&
        rolloverPeriods[1].closed_at === null,
      rolloverPeriods
    )

    // -----------------------------------------------------------------------
    // Anonymous access
    // -----------------------------------------------------------------------
    //
    // The entitlement functions are not granted to `anon`, but the guard inside
    // them must not rely on that: an anonymous request also has no auth.uid(),
    // which is the shape the service-role branch allows.

    const anonClient = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const { error: anonUsageError } = await anonClient.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check("an anonymous caller cannot read usage", Boolean(anonUsageError), {
      code: anonUsageError?.code,
      message: anonUsageError?.message,
    })

    const { error: anonReserveError } = await anonClient.rpc("reserve_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
      amount: 1,
      idempotency_key: `anon-${RUN_ID}`,
    })

    check(
      "an anonymous caller cannot reserve usage",
      Boolean(anonReserveError),
      { code: anonReserveError?.code, message: anonReserveError?.message }
    )

    // The service role is trusted server-side code and must still get through,
    // because the public checkout path will rely on it.
    const { error: serviceUsageError } = await admin.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "orders.monthly",
    })

    check("the service role can still read usage", !serviceUsageError, {
      code: serviceUsageError?.code,
      message: serviceUsageError?.message,
    })

    // -----------------------------------------------------------------------
    // Super-admin grants override the plan (requirement 8.3)
    // -----------------------------------------------------------------------

    await admin.from("entitlement_grants").insert({
      workspace_id: workspaceId,
      feature_key: "analytics.advanced",
      value: true,
      reason: "automated test grant",
    })

    const { data: grantedAnalytics } = await client.rpc("can_use_feature", {
      target_workspace_id: workspaceId,
      target_feature_key: "analytics.advanced",
    })

    check(
      "an active grant overrides the plan",
      grantedAnalytics === true,
      grantedAnalytics
    )

    await admin
      .from("entitlement_grants")
      .update({ revoked_at: new Date().toISOString() })
      .eq("workspace_id", workspaceId)
      .eq("feature_key", "analytics.advanced")

    const { data: revokedAnalytics } = await client.rpc("can_use_feature", {
      target_workspace_id: workspaceId,
      target_feature_key: "analytics.advanced",
    })

    check(
      "revoking the grant falls back to the plan",
      revokedAnalytics === false,
      revokedAnalytics
    )

    // -----------------------------------------------------------------------
    // Workspace count is limited per account
    // -----------------------------------------------------------------------
    // Last, because it moves the account onto a paid plan: every workspace is
    // its own FREE tenant, so an uncapped account could mint unlimited tenants.

    const { data: allowance } = await client.rpc("workspace_creation_allowance")

    check(
      "a Free account is allowed exactly one workspace",
      allowance?.[0]?.max_workspaces === 1 &&
        allowance?.[0]?.workspaces_used === 1 &&
        allowance?.[0]?.can_create === false,
      allowance
    )

    const { error: secondWorkspaceError } = await client.rpc(
      "create_workspace",
      {
        workspace_name: "Owner Second",
        workspace_slug: `owner-second-${RUN_ID}`,
      }
    )

    check(
      "a Free account cannot create a second workspace",
      secondWorkspaceError?.code === "22023",
      {
        code: secondWorkspaceError?.code,
        message: secondWorkspaceError?.message,
      }
    )

    // Upgrading the existing workspace raises the account's ceiling with it.
    const { data: standardPlan } = await admin
      .from("plans")
      .select("id")
      .eq("key", "STANDARD")
      .single()

    const { data: standardVersion } = await admin
      .from("plan_versions")
      .select("id")
      .eq("plan_id", standardPlan?.id ?? "")
      .order("version", { ascending: false })
      .limit(1)
      .single()

    if (!standardVersion) {
      throw new Error("no Standard plan version to test with")
    }

    await admin
      .from("subscriptions")
      .update({ plan_version_id: standardVersion.id })
      .eq("workspace_id", workspaceId)

    const { data: secondWorkspace, error: upgradedError } = await client.rpc(
      "create_workspace",
      {
        workspace_name: "Owner Second",
        workspace_slug: `owner-second-${RUN_ID}`,
      }
    )

    check(
      "a paid account can create a second workspace",
      !upgradedError && typeof secondWorkspace?.slug === "string",
      { error: upgradedError?.message, workspace: secondWorkspace }
    )
  } finally {
    for (const fixture of [owner, outsider]) {
      if (fixture) {
        // Every workspace the fixture created, not just its first: the
        // account-limit test above may have made a second one.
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
  finish("entitlement")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
