/**
 * Subscription expiry and workspace access.
 *
 * The case worth protecting above every other is the false positive: every
 * workspace is created on a FREE plan whose period ends at the end of the
 * calendar month, so an expiry rule that treated a passed `current_period_end`
 * as a lapse would lock every free merchant out of their dashboard on the first
 * of every month. Most of this suite exists to prove that cannot happen.
 *
 *   pnpm test:billing
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "billing-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `billing-${name}-${RUN_ID}@example.com`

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
    { workspace_name: `${name} Workspace`, workspace_slug: `billing-${name}-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

/**
 * Backdates the subscription period so it is unambiguously in the past.
 *
 * Both ends move together: the table enforces `current_period_end >
 * current_period_start`, so setting only the end would be rejected - and an
 * error swallowed here reads as "the rule is broken" four checks later.
 */
async function lapsePeriod(workspaceId: string, daysAgo: number) {
  const endedAt = new Date(Date.now() - daysAgo * 24 * 3600_000)
  const startedAt = new Date(endedAt.getTime() - 30 * 24 * 3600_000)

  const { error } = await admin
    .from("subscriptions")
    .update({
      current_period_end: endedAt.toISOString(),
      current_period_start: startedAt.toISOString(),
    })
    .eq("workspace_id", workspaceId)

  if (error) {
    throw new Error(`could not lapse the period: ${error.message}`)
  }
}

/** Moves a workspace onto a paid plan version, by price rather than by name. */
async function moveToPaidPlan(workspaceId: string) {
  const { data: paidVersion } = await admin
    .from("plan_versions")
    .select("id, plan_prices!inner(amount_minor, active)")
    .eq("plan_prices.active", true)
    .gt("plan_prices.amount_minor", 0)
    .limit(1)
    .single()

  if (!paidVersion) {
    throw new Error("no paid plan version found to test with")
  }

  await admin
    .from("subscriptions")
    .update({ plan_version_id: paidVersion.id })
    .eq("workspace_id", workspaceId)

  return paidVersion.id
}

async function blocked(fixture: Fixture): Promise<boolean | undefined> {
  const { data, error } = await fixture.client.rpc("subscription_access_blocked", {
    target_workspace_id: fixture.workspaceId,
  })

  if (error) {
    throw new Error(`blocked check failed: ${error.message}`)
  }

  return data as boolean
}

async function main() {
  console.log(`Billing enforcement test (${config.target})\n`)

  let free: Fixture | undefined
  let paid: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    free = await createFixture("free")
    paid = await createFixture("paid")
    outsider = await createFixture("outsider")

    // -----------------------------------------------------------------------
    // The false positive
    // -----------------------------------------------------------------------

    check(
      "a fresh workspace is not blocked",
      (await blocked(free)) === false,
      await blocked(free)
    )

    await lapsePeriod(free.workspaceId, 400)

    const freeBlocked = await blocked(free)

    check(
      "a FREE workspace is not blocked when its period ends",
      freeBlocked === false,
      freeBlocked
    )

    const { data: freeSuspended } = await admin.rpc("enforce_subscription_expiry")

    // The sweep is global, so it may suspend other fixtures; what matters is that
    // this one is untouched.
    const { data: freeSubscription } = await admin
      .from("subscriptions")
      .select("status")
      .eq("workspace_id", free.workspaceId)
      .single()

    check(
      "the sweep does not suspend a FREE workspace",
      freeSubscription?.status !== "SUSPENDED",
      { status: freeSubscription?.status, sweepSuspended: freeSuspended }
    )

    // -----------------------------------------------------------------------
    // The real lapse
    // -----------------------------------------------------------------------

    await moveToPaidPlan(paid.workspaceId)
    await lapsePeriod(paid.workspaceId, 1)

    check(
      "a paid plan inside its grace period still works",
      (await blocked(paid)) === false,
      await blocked(paid)
    )

    await lapsePeriod(paid.workspaceId, 30)

    check(
      "a paid plan past its grace period is blocked",
      (await blocked(paid)) === true,
      await blocked(paid)
    )

    // -----------------------------------------------------------------------
    // The sweep makes the state true, not just the check
    // -----------------------------------------------------------------------

    const { data: swept, error: sweepError } = await admin.rpc(
      "enforce_subscription_expiry"
    )

    check(
      "the sweep suspends a lapsed paid subscription",
      !sweepError && (swept ?? 0) >= 1,
      { error: sweepError?.message, suspended: swept }
    )

    const { data: lapsedSubscription } = await admin
      .from("subscriptions")
      .select("status, suspended_at")
      .eq("workspace_id", paid.workspaceId)
      .single()

    check(
      "the subscription records that it was suspended",
      lapsedSubscription?.status === "SUSPENDED" &&
        lapsedSubscription.suspended_at !== null,
      lapsedSubscription
    )

    check(
      "a suspended subscription stays blocked",
      (await blocked(paid)) === true,
      await blocked(paid)
    )

    // -----------------------------------------------------------------------
    // The storefront does not go dark
    // -----------------------------------------------------------------------
    // Requirement 9.3: public stores stay live while a merchant is denied their
    // dashboard. That holds only because this reads the subscription and never
    // the workspace - `resolve_storefront` keys off the workspace's own status.
    const { data: paidWorkspace } = await admin
      .from("workspaces")
      .select("status")
      .eq("id", paid.workspaceId)
      .single()

    check(
      "suspending billing leaves the workspace itself ACTIVE",
      paidWorkspace?.status === "ACTIVE",
      paidWorkspace
    )

    const { data: freeWorkspace } = await admin
      .from("workspaces")
      .select("status")
      .eq("id", free.workspaceId)
      .single()

    check(
      "the sweep touches no workspace at all",
      freeWorkspace?.status === "ACTIVE",
      freeWorkspace
    )

    // -----------------------------------------------------------------------
    // Not an oracle for other people's subscriptions
    // -----------------------------------------------------------------------

    const { error: outsiderError } = await outsider.client.rpc(
      "subscription_access_blocked",
      { target_workspace_id: paid.workspaceId }
    )

    check(
      "a non-member cannot read another workspace's billing state",
      outsiderError?.code === "42501",
      { code: outsiderError?.code, message: outsiderError?.message }
    )

    const { error: internalError } = await outsider.client.rpc(
      "workspace_plan_is_paid",
      { target_workspace_id: paid.workspaceId }
    )

    check(
      "the internal helpers are not callable by a merchant",
      Boolean(internalError),
      internalError?.code
    )

    // -----------------------------------------------------------------------
    // The sweep is not a merchant tool
    // -----------------------------------------------------------------------

    const { error: sweepAsMerchant } = await outsider.client.rpc(
      "enforce_subscription_expiry"
    )

    check(
      "a merchant cannot run the enforcement sweep",
      Boolean(sweepAsMerchant),
      sweepAsMerchant?.code
    )
  } finally {
    for (const fixture of [free, paid, outsider]) {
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
  }

  console.log()
  finish("billing")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
