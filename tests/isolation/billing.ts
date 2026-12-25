/**
 * Subscription expiry and workspace access.
 *
 * The case worth protecting above every other is the false positive: every
 * workspace is created on a FREE plan whose period ends at the end of the
 * calendar month, so an expiry rule that treated a passed `current_period_end`
 * as a lapse would lock every free merchant out of their dashboard on the first
 * of every month. Most of this suite exists to prove that cannot happen.
 *
 *   pnpm legacy:billing
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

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

/**
 * Moves a workspace onto a paid plan version, by price rather than by name.
 *
 * Deterministic — ordered by the plan's sort order — and returns the plan name
 * so a caller can assert against what it actually picked rather than a
 * hard-coded "Standard".
 */
async function moveToPaidPlan(
  workspaceId: string
): Promise<{ id: string; name: string | null }> {
  const { data: paidVersion } = await admin
    .from("plan_versions")
    .select("id, plans!inner(name, sort_order), plan_prices!inner(amount_minor, active)")
    .eq("plan_prices.active", true)
    .gt("plan_prices.amount_minor", 0)
    .order("sort_order", { referencedTable: "plans", ascending: true })
    .limit(1)
    .single()

  if (!paidVersion) {
    throw new Error("no paid plan version found to test with")
  }

  await admin
    .from("subscriptions")
    .update({ plan_version_id: paidVersion.id })
    .eq("workspace_id", workspaceId)

  const plan = Array.isArray(paidVersion.plans)
    ? paidVersion.plans[0]
    : paidVersion.plans

  return { id: paidVersion.id, name: plan?.name ?? null }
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
  let billing: Fixture | undefined
  let operator: Fixture | undefined

  try {
    free = await createFixture("free")
    paid = await createFixture("paid")
    outsider = await createFixture("outsider")
    billing = await createFixture("billing")
    operator = await createFixture("operator")

    const { error: grantError } = await admin.from("platform_admins").insert({
      user_id: operator.userId,
      email: `billing-operator-${RUN_ID}@example.com`,
      note: "billing test",
    })

    if (grantError) {
      throw new Error(`could not grant the operator: ${grantError.message}`)
    }

    // -----------------------------------------------------------------------
    // The false positive
    // -----------------------------------------------------------------------

    const freshFreeBlocked = await blocked(free)

    check(
      "a fresh workspace is not blocked",
      freshFreeBlocked === false,
      freshFreeBlocked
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
    const { data: freeSubscription, error: freeSubscriptionError } = await admin
      .from("subscriptions")
      .select("status")
      .eq("workspace_id", free.workspaceId)
      .single()

    // Asserting the read succeeded too: a failed read returns no row, and
    // `undefined !== "SUSPENDED"` would pass for the wrong reason.
    check(
      "the sweep does not suspend a FREE workspace",
      !freeSubscriptionError && freeSubscription?.status === "ACTIVE",
      { error: freeSubscriptionError?.message, status: freeSubscription?.status, sweepSuspended: freeSuspended }
    )

    // -----------------------------------------------------------------------
    // The real lapse
    // -----------------------------------------------------------------------

    await moveToPaidPlan(paid.workspaceId)
    await lapsePeriod(paid.workspaceId, 1)

    const paidInGraceBlocked = await blocked(paid)

    check(
      "a paid plan inside its grace period still works",
      paidInGraceBlocked === false,
      paidInGraceBlocked
    )

    await lapsePeriod(paid.workspaceId, 30)

    const paidLapsedBlocked = await blocked(paid)

    check(
      "a paid plan past its grace period is blocked",
      paidLapsedBlocked === true,
      paidLapsedBlocked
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

    const suspendedBlocked = await blocked(paid)

    check(
      "a suspended subscription stays blocked",
      suspendedBlocked === true,
      suspendedBlocked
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
      internalError?.code === "42501",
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
      sweepAsMerchant?.code === "42501",
      sweepAsMerchant?.code
    )

    // -----------------------------------------------------------------------
    // Invoices and the offline payment path
    // -----------------------------------------------------------------------
    // Requirement 19.4: an operator records a payment verified out of band, and
    // that becomes a renewed period. The state machine is shared with the (later)
    // gateway path, so proving it here is what makes that path trustworthy.

    if (!billing || !operator) {
      throw new Error("billing fixtures missing")
    }

    const billingPlan = await moveToPaidPlan(billing.workspaceId)

    const { data: billingSubscriptionRow } = await admin
      .from("subscriptions")
      .select("id")
      .eq("workspace_id", billing.workspaceId)
      .single()

    const billingSubscriptionId = billingSubscriptionRow?.id

    const { data: invoiceId, error: issueError } = await operator.client.rpc(
      "admin_issue_invoice",
      { p_workspace_id: billing.workspaceId, p_reason: "renewal due" }
    )

    check(
      "an operator can issue a renewal invoice",
      !issueError && typeof invoiceId === "string",
      { error: issueError?.message, invoiceId }
    )

    const { data: issuedInvoice } = await admin
      .from("subscription_invoices")
      .select(
        "id, status, total_minor, currency, period_start, period_end, number"
      )
      .eq("id", invoiceId ?? "")
      .single()

    check(
      "the invoice snapshots a price and opens",
      issuedInvoice?.status === "OPEN" &&
        (issuedInvoice?.total_minor ?? 0) > 0 &&
        typeof issuedInvoice?.number === "string",
      issuedInvoice
    )

    const { data: secondInvoiceId } = await operator.client.rpc(
      "admin_issue_invoice",
      { p_workspace_id: billing.workspaceId, p_reason: "again" }
    )

    check(
      "issuing the same period twice returns the same invoice",
      secondInvoiceId === invoiceId,
      { first: invoiceId, second: secondInvoiceId }
    )

    const { error: outsiderPaymentError } = await outsider.client.rpc(
      "admin_record_manual_payment",
      {
        p_invoice_id: invoiceId,
        p_amount_minor: issuedInvoice?.total_minor ?? 0,
        p_reference: "NOT-MINE",
        p_reason: "not mine to do",
      }
    )

    check(
      "a merchant cannot record a payment",
      outsiderPaymentError?.code === "42501",
      outsiderPaymentError?.code
    )

    const { error: wrongAmountError } = await operator.client.rpc(
      "admin_record_manual_payment",
      {
        p_invoice_id: invoiceId,
        p_amount_minor: 1,
        p_reference: `WRONG-${RUN_ID}`,
        p_reason: "wrong amount",
      }
    )

    check(
      "a payment that does not match the invoice is refused",
      wrongAmountError?.code === "22023",
      wrongAmountError?.code
    )

    const { error: payError } = await operator.client.rpc(
      "admin_record_manual_payment",
      {
        p_invoice_id: invoiceId,
        p_amount_minor: issuedInvoice?.total_minor ?? 0,
        p_reference: `BANK-${RUN_ID}`,
        p_reason: "bank transfer confirmed",
      }
    )

    const { data: paidInvoice } = await admin
      .from("subscription_invoices")
      .select("status, paid_at, paid_source")
      .eq("id", invoiceId ?? "")
      .single()

    check(
      "recording the payment marks the invoice paid",
      !payError &&
        paidInvoice?.status === "PAID" &&
        paidInvoice.paid_source === "MANUAL" &&
        paidInvoice.paid_at !== null,
      { error: payError?.message, paidInvoice }
    )

    const { data: renewedSubscription } = await admin
      .from("subscriptions")
      .select("status, suspended_at, current_period_end")
      .eq("workspace_id", billing.workspaceId)
      .single()

    check(
      "paying the invoice reactivates the subscription to the invoice period",
      renewedSubscription?.status === "ACTIVE" &&
        renewedSubscription.suspended_at === null &&
        new Date(renewedSubscription.current_period_end).getTime() >=
          new Date(issuedInvoice?.period_end ?? 0).getTime(),
      { subscription: renewedSubscription, invoiceEnd: issuedInvoice?.period_end }
    )

    const { data: attemptRow } = await admin
      .from("platform_payment_attempts")
      .select("provider_key, status, amount_minor")
      .eq("invoice_id", invoiceId ?? "")
      .maybeSingle()

    check(
      "the offline payment is recorded in the platform ledger",
      attemptRow?.provider_key === "manual" &&
        attemptRow.status === "SUCCEEDED" &&
        attemptRow.amount_minor === issuedInvoice?.total_minor,
      attemptRow
    )

    const restoredBlocked = await blocked(billing)

    check(
      "access is restored for the workspace's members",
      restoredBlocked === false,
      restoredBlocked
    )

    const { data: summary, error: summaryError } = await billing.client.rpc(
      "subscription_billing_summary",
      { target_workspace_id: billing.workspaceId }
    )

    check(
      "a member can read their own billing summary",
      !summaryError && summary?.[0]?.plan_name === billingPlan.name,
      { error: summaryError?.message, summary, expected: billingPlan.name }
    )

    const { data: invoiceList, error: invoiceListError } =
      await billing.client.rpc("workspace_invoices", {
        target_workspace_id: billing.workspaceId,
      })

    check(
      "a member can list their own invoices",
      !invoiceListError && (invoiceList ?? []).length >= 1,
      { error: invoiceListError?.message, invoiceList }
    )

    const { error: invoiceListOutsiderError } = await outsider.client.rpc(
      "workspace_invoices",
      { target_workspace_id: billing.workspaceId }
    )

    check(
      "a non-member cannot list invoices",
      invoiceListOutsiderError?.code === "42501",
      invoiceListOutsiderError?.code
    )

    // Retry-safety: the function the future gateway callback will call must be a
    // no-op the second time.
    const { error: replayError } = await admin.rpc("mark_invoice_paid", {
      target_invoice_id: invoiceId,
      reported_amount_minor: issuedInvoice?.total_minor ?? 0,
      reported_currency: issuedInvoice?.currency ?? "USD",
      reported_reference: `BANK-${RUN_ID}`,
      reported_source: "MANUAL",
    })

    check(
      "re-applying a payment to a paid invoice is a no-op",
      !replayError,
      replayError?.message
    )

    const { error: summaryOutsiderError } = await outsider.client.rpc(
      "subscription_billing_summary",
      { target_workspace_id: billing.workspaceId }
    )

    check(
      "a non-member cannot read the billing summary",
      summaryOutsiderError?.code === "42501",
      summaryOutsiderError?.code
    )

    const { data: auditRows } = await admin
      .from("platform_audit_log")
      .select("action")
      .eq("actor_id", operator.userId)
      .eq("action", "billing.manual_payment")

    check(
      "the manual payment is audited with the operator as actor",
      (auditRows ?? []).length >= 1,
      auditRows
    )

    // -----------------------------------------------------------------------
    // Cancellation is scheduled, reactivation is explicit
    // -----------------------------------------------------------------------

    const { error: cancelError } = await operator.client.rpc(
      "admin_cancel_subscription",
      { p_workspace_id: billing.workspaceId, p_reason: "not renewing" }
    )

    const { data: cancelled } = await admin
      .from("subscriptions")
      .select("cancellation_effective_at, status")
      .eq("workspace_id", billing.workspaceId)
      .single()

    check(
      "cancelling schedules the lapse instead of cutting access immediately",
      !cancelError &&
        cancelled?.cancellation_effective_at !== null &&
        cancelled?.status === "ACTIVE",
      { error: cancelError?.message, cancelled }
    )

    // A scheduled cancellation must stop the renewal sweep from invoicing it.
    const { error: cancelledSweepError } = await admin.rpc(
      "ensure_renewal_invoices"
    )

    const { data: openAfterCancel } = await admin
      .from("subscription_invoices")
      .select("id")
      .eq("subscription_id", billingSubscriptionId ?? "")
      .eq("status", "OPEN")

    check(
      "a cancelled subscription is not invoiced again",
      !cancelledSweepError && (openAfterCancel ?? []).length === 0,
      { error: cancelledSweepError?.message, openInvoices: openAfterCancel }
    )

    await lapsePeriod(billing.workspaceId, 30)

    const futureEnd = new Date(Date.now() + 30 * 24 * 3600_000).toISOString()

    const { error: reactivateError } = await operator.client.rpc(
      "admin_reactivate_subscription",
      {
        p_workspace_id: billing.workspaceId,
        p_period_end: futureEnd,
        p_reason: "paid again",
      }
    )

    const { data: reactivated } = await admin
      .from("subscriptions")
      .select("status, suspended_at, cancelled_at, current_period_end")
      .eq("workspace_id", billing.workspaceId)
      .single()

    check(
      "reactivating clears the lapse and extends the period",
      !reactivateError &&
        reactivated?.status === "ACTIVE" &&
        reactivated.suspended_at === null &&
        reactivated.cancelled_at === null &&
        new Date(reactivated.current_period_end).getTime() >=
          new Date(futureEnd).getTime(),
      { error: reactivateError?.message, reactivated }
    )

    const { data: prepared, error: renewError } = await admin.rpc(
      "ensure_renewal_invoices"
    )

    check(
      "the renewal sweep opens an invoice for a paid workspace",
      !renewError && (prepared ?? 0) >= 1,
      { error: renewError?.message, prepared }
    )
  } finally {
    for (const fixture of [free, paid, outsider, billing, operator]) {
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
  finish("billing")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
