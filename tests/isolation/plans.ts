/**
 * Plan changes and subscription payments.
 *
 * The behaviour a merchant triggers when they pick a plan, and the money that
 * follows it: a paid plan starts on a trial with one invoice, an upgrade applies
 * at once, a downgrade waits for the period already paid for, and a provider
 * callback settles an invoice exactly once.
 *
 * Every isolation check asserts the absence of an error as well as the absence of
 * rows — a query that failed with a permission error also returns nothing.
 *
 *   pnpm legacy:plans
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "plan-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  slug: string
}

async function createFixture(
  name: string,
  plan?: { key: string; interval: "MONTHLY" | "YEARLY" }
): Promise<Fixture> {
  const email = `plan-${name}-${RUN_ID}@example.com`
  const slug = `${name}-plan-${RUN_ID}`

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
      workspace_name: `${name} Co`,
      workspace_slug: slug,
      target_plan_key: plan?.key ?? "FREE",
      target_interval: plan?.interval ?? "MONTHLY",
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id, slug }
}

async function subscriptionOf(workspaceId: string) {
  const { data } = await admin
    .from("subscriptions")
    .select(
      "status, billing_interval, current_period_start, current_period_end, scheduled_plan_version_id, scheduled_change_at, plan_versions(version, plans(key, sort_order))"
    )
    .eq("workspace_id", workspaceId)
    .maybeSingle()

  if (!data) {
    return null
  }

  // PostgREST types a to-one embed as an object, but can return an array; both
  // shapes are handled so the assertions are about behaviour, not typing.
  const version = Array.isArray(data.plan_versions)
    ? data.plan_versions[0]
    : data.plan_versions

  const plan = Array.isArray(version?.plans) ? version?.plans[0] : version?.plans

  return { ...data, planKey: plan?.key ?? null }
}

async function openInvoice(workspaceId: string) {
  const { data } = await admin
    .from("subscription_invoices")
    .select("id, number, status, currency, total_minor, period_start, period_end")
    .eq("workspace_id", workspaceId)
    .eq("status", "OPEN")
    .maybeSingle()

  return data
}

async function main() {
  console.log(`Plan test (${config.target})\n`)

  let paid: Fixture | undefined
  let free: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    // -----------------------------------------------------------------------
    // Creating on a chosen plan
    // -----------------------------------------------------------------------

    paid = await createFixture("paid", { key: "STANDARD", interval: "YEARLY" })
    free = await createFixture("free")
    outsider = await createFixture("outsider")

    const trial = await subscriptionOf(paid.workspaceId)
    const trialDays =
      (Date.parse(trial!.current_period_end) - Date.parse(trial!.current_period_start)) /
      86_400_000

    check(
      "a workspace created on a paid plan starts on a trial",
      trial?.status === "TRIALING",
      trial
    )

    check(
      "the trial is 14 days whatever the interval",
      Math.round(trialDays) === 14,
      trialDays
    )

    check(
      "the chosen interval is recorded",
      trial?.billing_interval === "YEARLY",
      trial?.billing_interval
    )

    const invoice = await openInvoice(paid.workspaceId)

    check(
      "exactly one invoice is open, in the catalogue's currency",
      invoice?.status === "OPEN" && invoice?.currency === "BDT",
      invoice
    )

    check(
      "the invoice is for the yearly price",
      invoice?.total_minor === 2790000,
      invoice?.total_minor
    )

    // The invoice covers the period *after* the trial, because paying it has to
    // buy a period.
    check(
      "the invoice covers the first period after the trial",
      invoice !== null &&
        Date.parse(invoice.period_start) >= Date.parse(trial!.current_period_end),
      { invoice, trialEnd: trial?.current_period_end }
    )

    const { data: storeLimit } = await paid.client.rpc("get_limit", {
      target_workspace_id: paid.workspaceId,
      target_resource_key: "stores.max",
    })

    check("the plan's limits apply to the new workspace", storeLimit === 3, storeLimit)

    const freeInvoice = await openInvoice(free.workspaceId)

    check(
      "a free workspace is created with nothing to pay",
      freeInvoice === null,
      freeInvoice
    )

    // -----------------------------------------------------------------------
    // Upgrading
    // -----------------------------------------------------------------------

    const upgraded = await free!.client.rpc("change_workspace_plan", {
      target_workspace_id: free!.workspaceId,
      target_plan_key: "PREMIUM",
      target_interval: "MONTHLY",
    })

    check(
      "an upgrade applies immediately",
      upgraded.data?.[0]?.outcome === "APPLIED" &&
        upgraded.data?.[0]?.status === "TRIALING",
      upgraded.error?.message ?? upgraded.data
    )

    const afterUpgrade = await subscriptionOf(free!.workspaceId)

    check(
      "the subscription is on the new plan",
      afterUpgrade?.planKey === "PREMIUM",
      afterUpgrade?.plan_versions
    )

    const { data: upgradedLimit } = await free!.client.rpc("get_limit", {
      target_workspace_id: free!.workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "the limits propagate without re-provisioning",
      upgradedLimit === 20,
      upgradedLimit
    )

    const unchanged = await free!.client.rpc("change_workspace_plan", {
      target_workspace_id: free!.workspaceId,
      target_plan_key: "PREMIUM",
      target_interval: "MONTHLY",
    })

    check(
      "choosing the plan you are on is a no-op",
      unchanged.data?.[0]?.outcome === "UNCHANGED",
      unchanged.data
    )

    const openAfterUpgrade = await openInvoice(free!.workspaceId)

    check(
      "the upgrade leaves exactly one open invoice",
      openAfterUpgrade?.total_minor === 990000,
      openAfterUpgrade
    )

    // -----------------------------------------------------------------------
    // Downgrading
    // -----------------------------------------------------------------------

    const downgraded = await free!.client.rpc("change_workspace_plan", {
      target_workspace_id: free!.workspaceId,
      target_plan_key: "STANDARD",
      target_interval: "MONTHLY",
    })

    check(
      "a downgrade is scheduled rather than applied",
      downgraded.data?.[0]?.outcome === "SCHEDULED",
      downgraded.error?.message ?? downgraded.data
    )

    const afterSchedule = await subscriptionOf(free!.workspaceId)

    check(
      "nothing changed yet",
      afterSchedule?.planKey === "PREMIUM" &&
        afterSchedule?.scheduled_plan_version_id !== null,
      afterSchedule?.planKey
    )

    check(
      "the invoice for the declined period is cancelled",
      (await openInvoice(free!.workspaceId)) === null,
      await openInvoice(free!.workspaceId)
    )

    // Bring the schedule due, then apply it the way the sweep does.
    await admin
      .from("subscriptions")
      .update({ scheduled_change_at: new Date(Date.now() - 60_000).toISOString() })
      .eq("workspace_id", free!.workspaceId)

    const { data: applied } = await admin.rpc("apply_scheduled_plan_changes")

    check("the sweep applies a due change", (applied ?? 0) >= 1, applied)

    const afterApply = await subscriptionOf(free!.workspaceId)

    check(
      "the subscription moves and the schedule is cleared",
      afterApply?.planKey === "STANDARD" &&
        afterApply?.scheduled_plan_version_id === null,
      afterApply?.planKey
    )

    check(
      "the new period is billed, not free",
      (await openInvoice(free!.workspaceId))?.total_minor === 290000,
      await openInvoice(free!.workspaceId)
    )

    // -----------------------------------------------------------------------
    // Authorization
    // -----------------------------------------------------------------------

    const foreign = await outsider!.client.rpc("change_workspace_plan", {
      target_workspace_id: paid!.workspaceId,
      target_plan_key: "PREMIUM",
      target_interval: "MONTHLY",
    })

    check(
      "a non-member cannot change another workspace's plan",
      foreign.error !== null,
      foreign.error?.message
    )

    const anon = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const anonymous = await anon.rpc("change_workspace_plan", {
      target_workspace_id: paid!.workspaceId,
      target_plan_key: "PREMIUM",
      target_interval: "MONTHLY",
    })

    check(
      "an anonymous caller cannot change a plan",
      anonymous.error !== null,
      anonymous.error?.message
    )

    // -----------------------------------------------------------------------
    // Paying an invoice
    // -----------------------------------------------------------------------

    const payable = await openInvoice(free!.workspaceId)

    const { data: attempt, error: attemptError } = await free!.client.rpc(
      "create_platform_payment_attempt",
      {
        target_invoice_id: payable!.id,
        target_provider_key: "manual_test",
        p_idempotency_key: `plans-test-${RUN_ID}`,
        target_return_url: "https://example.com/billing?payment=return",
        target_cancel_url: "https://example.com/billing?payment=cancelled",
      }
    )

    check(
      "an attempt is opened for the invoice's own amount",
      attemptError === null &&
        attempt?.amount_minor === 290000 &&
        attempt?.currency === "BDT",
      attemptError?.message ?? attempt
    )

    // Through the merchant's own session: the function checks membership, and
    // the service-role client has no `auth.uid()` to check.
    await free!.client.rpc("mark_platform_payment_attempt_pending", {
      target_attempt_id: attempt!.id,
      target_provider_reference: `plans-ref-${RUN_ID}`,
      target_provider_metadata: {},
    })

    // A payment for a different figure is not a payment for this invoice.
    const mismatched = await admin.rpc("apply_platform_payment_result", {
      payment_provider_key: "manual_test",
      reported_event_id: `plans-evt-a-${RUN_ID}`,
      reported_reference: `plans-ref-${RUN_ID}`,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: 1,
      reported_currency: "BDT",
      provider_event_type: "test.payment.succeeded",
      raw_payload: {},
    })

    check(
      "a mismatched amount is refused",
      mismatched.data?.[0]?.applied === false &&
        mismatched.data?.[0]?.rejection_reason !== null,
      mismatched.error?.message ?? mismatched.data
    )

    // Restore the attempt, which the rejection marked FAILED.
    await admin
      .from("platform_payment_attempts")
      .update({ status: "PENDING" })
      .eq("id", attempt!.id)

    const settled = await admin.rpc("apply_platform_payment_result", {
      payment_provider_key: "manual_test",
      reported_event_id: `plans-evt-b-${RUN_ID}`,
      reported_reference: `plans-ref-${RUN_ID}`,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: 290000,
      reported_currency: "BDT",
      provider_event_type: "test.payment.succeeded",
      raw_payload: {},
    })

    check(
      "a matching payment settles the invoice",
      settled.data?.[0]?.applied === true &&
        settled.data?.[0]?.subscription_status === "ACTIVE",
      settled.error?.message ?? settled.data
    )

    const paidInvoice = await admin
      .from("subscription_invoices")
      .select("status, paid_at")
      .eq("id", payable!.id)
      .maybeSingle()

    check(
      "the invoice is PAID",
      paidInvoice.data?.status === "PAID" && paidInvoice.data?.paid_at !== null,
      paidInvoice.data
    )

    const repeated = await admin.rpc("apply_platform_payment_result", {
      payment_provider_key: "manual_test",
      reported_event_id: `plans-evt-b-${RUN_ID}`,
      reported_reference: `plans-ref-${RUN_ID}`,
      reported_outcome: "SUCCEEDED",
      reported_amount_minor: 290000,
      reported_currency: "BDT",
      provider_event_type: "test.payment.succeeded",
      raw_payload: {},
    })

    check(
      "the same provider event is applied only once",
      repeated.data?.[0]?.applied === false,
      repeated.error?.message ?? repeated.data
    )

    const { count: paidCount } = await admin
      .from("subscription_invoices")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", free!.workspaceId)
      .eq("status", "PAID")

    check("exactly one invoice was paid", paidCount === 1, paidCount)

    // -----------------------------------------------------------------------
    // A free workspace never lapses
    // -----------------------------------------------------------------------

    const other = await createFixture("lapsing")
    await other.client.rpc("change_workspace_plan", {
      target_workspace_id: other.workspaceId,
      target_plan_key: "STANDARD",
      target_interval: "MONTHLY",
    })

    // Move the paid trial into the past, past the grace window.
    await admin
      .from("subscriptions")
      .update({
        current_period_start: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        current_period_end: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      })
      .eq("workspace_id", other.workspaceId)

    const { data: suspended } = await admin.rpc("enforce_subscription_expiry")

    check("a lapsed paid trial is suspended", (suspended ?? 0) >= 1, suspended)

    const blocked = await other.client.rpc("subscription_access_blocked", {
      target_workspace_id: other.workspaceId,
    })

    check("and the dashboard is blocked", blocked.data === true, blocked.data)

    // Applying a change grants a fresh period, so allowing this would let a
    // suspended workspace reactivate itself for free by moving plan.
    const suspendedUpgrade = await other.client.rpc("change_workspace_plan", {
      target_workspace_id: other.workspaceId,
      target_plan_key: "PREMIUM",
      target_interval: "MONTHLY",
    })

    check(
      "a suspended workspace cannot upgrade its way back in",
      suspendedUpgrade.error !== null,
      suspendedUpgrade.error?.message
    )

    // Back to free: nothing to pay, so nothing to block.
    await other.client.rpc("change_workspace_plan", {
      target_workspace_id: other.workspaceId,
      target_plan_key: "FREE",
      target_interval: "MONTHLY",
    })

    await admin
      .from("subscriptions")
      .update({ scheduled_change_at: new Date(Date.now() - 60_000).toISOString() })
      .eq("workspace_id", other.workspaceId)

    await admin.rpc("apply_scheduled_plan_changes")

    const freed = await subscriptionOf(other.workspaceId)
    const freedBlocked = await other.client.rpc("subscription_access_blocked", {
      target_workspace_id: other.workspaceId,
    })

    check(
      "moving to the free plan restores access",
      freed?.planKey === "FREE" &&
        freed?.status === "ACTIVE" &&
        freedBlocked.data === false,
      { plan: freed?.planKey, status: freed?.status, blocked: freedBlocked.data }
    )

    await admin.from("workspaces").delete().eq("id", other.workspaceId)
    await admin.auth.admin.deleteUser(other.userId)
  } finally {
    for (const fixture of [paid, free, outsider]) {
      if (!fixture) continue

      await admin.from("workspaces").delete().eq("id", fixture.workspaceId)
      await admin.auth.admin.deleteUser(fixture.userId)
    }
  }

  finish("plans")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
