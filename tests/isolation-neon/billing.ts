/**
 * Subscription expiry and workspace access — Neon/PGlite port of
 * tests/isolation/billing.ts.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  expectCode,
  planVersion,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type Fixture = {
  userId: string
  email: string
  workspaceId: string
}

async function createFixture(
  db: IsolationDb,
  name: string,
  platformAdmin = false
): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `billing-${name}@example.com`,
    fullName: `${name} Tester`,
    isPlatformAdmin: platformAdmin,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Workspace`,
    slug: `billing-${name}-workspace`,
  })
  return { userId: user.id, email: user.email, workspaceId: workspace.id }
}

async function lapsePeriod(db: IsolationDb, workspaceId: string, daysAgo: number) {
  const endedAt = new Date(Date.now() - daysAgo * 24 * 3600_000)
  const startedAt = new Date(endedAt.getTime() - 30 * 24 * 3600_000)
  await db.service(async (client) => {
    await client.query(
      `update public.subscriptions
       set current_period_end = $1, current_period_start = $2
       where workspace_id = $3`,
      [endedAt.toISOString(), startedAt.toISOString(), workspaceId]
    )
  })
}

async function moveToPaidPlan(db: IsolationDb, workspaceId: string) {
  const versionId = await planVersion(db, "STANDARD")
  await db.service(async (client) => {
    await client.query(
      "update public.subscriptions set plan_version_id = $1 where workspace_id = $2",
      [versionId, workspaceId]
    )
  })
  const name = await db.scalar<string>(
    `select p.name from public.plans p
     join public.plan_versions pv on pv.plan_id = p.id
     where pv.id = $1`,
    [versionId]
  )
  return { id: versionId, name }
}

async function blocked(db: IsolationDb, fixture: Fixture) {
  return db.user(fixture.userId, fixture.workspaceId, async (client) => {
    const result = await client.query(
      "select public.subscription_access_blocked($1) as blocked",
      [fixture.workspaceId]
    )
    return (result.rows[0] as { blocked: boolean }).blocked
  })
}

withIsolationDb(async (db) => {
  const free = await createFixture(db, "free")
  const paid = await createFixture(db, "paid")
  const outsider = await createFixture(db, "outsider")
  const billing = await createFixture(db, "billing")
  const operator = await createFixture(db, "operator", true)

  // -------------------------------------------------------------------------
  // The false positive
  // -------------------------------------------------------------------------

  const freshFreeBlocked = await blocked(db, free)
  check("a fresh workspace is not blocked", freshFreeBlocked === false, freshFreeBlocked)

  await lapsePeriod(db, free.workspaceId, 400)
  const freeBlocked = await blocked(db, free)
  check(
    "a FREE workspace is not blocked when its period ends",
    freeBlocked === false,
    freeBlocked
  )

  const sweepResult = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.enforce_subscription_expiry() as suspended"
      )
      return Number((result.rows[0] as { suspended: number }).suspended)
    })
  )
  const freeSubscription = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.subscriptions where workspace_id = $1",
      [free.workspaceId]
    )
    return result.rows[0] as { status: string } | undefined
  })
  check(
    "the sweep does not suspend a FREE workspace",
    sweepResult.ok && freeSubscription?.status === "ACTIVE",
    { sweepResult, freeSubscription }
  )

  // -------------------------------------------------------------------------
  // The real lapse
  // -------------------------------------------------------------------------

  await moveToPaidPlan(db, paid.workspaceId)
  await lapsePeriod(db, paid.workspaceId, 1)
  const paidInGraceBlocked = await blocked(db, paid)
  check(
    "a paid plan inside its grace period still works",
    paidInGraceBlocked === false,
    paidInGraceBlocked
  )

  await lapsePeriod(db, paid.workspaceId, 30)
  const paidLapsedBlocked = await blocked(db, paid)
  check(
    "a paid plan past its grace period is blocked",
    paidLapsedBlocked === true,
    paidLapsedBlocked
  )

  // -------------------------------------------------------------------------
  // The sweep makes the state true, not just the check
  // -------------------------------------------------------------------------

  const swept = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.enforce_subscription_expiry() as suspended"
      )
      return Number((result.rows[0] as { suspended: number }).suspended)
    })
  )
  check(
    "the sweep suspends a lapsed paid subscription",
    swept.ok && swept.value >= 1,
    swept
  )

  const lapsedSubscription = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, suspended_at
       from public.subscriptions where workspace_id = $1`,
      [paid.workspaceId]
    )
    return result.rows[0] as { status: string; suspended_at: unknown }
  })
  check(
    "the subscription records that it was suspended",
    lapsedSubscription.status === "SUSPENDED" &&
      lapsedSubscription.suspended_at !== null,
    lapsedSubscription
  )

  const suspendedBlocked = await blocked(db, paid)
  check("a suspended subscription stays blocked", suspendedBlocked === true, suspendedBlocked)

  // -------------------------------------------------------------------------
  // The storefront does not go dark
  // -------------------------------------------------------------------------

  const paidWorkspace = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.workspaces where id = $1",
      [paid.workspaceId]
    )
    return result.rows[0] as { status: string }
  })
  check(
    "suspending billing leaves the workspace itself ACTIVE",
    paidWorkspace.status === "ACTIVE",
    paidWorkspace
  )

  const freeWorkspace = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.workspaces where id = $1",
      [free.workspaceId]
    )
    return result.rows[0] as { status: string }
  })
  check("the sweep touches no workspace at all", freeWorkspace.status === "ACTIVE", freeWorkspace)

  // -------------------------------------------------------------------------
  // Not an oracle for other people's subscriptions
  // -------------------------------------------------------------------------

  const outsiderBlocked = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select public.subscription_access_blocked($1)", [
          paid.workspaceId,
        ])
      }),
    "42501"
  )
  check(
    "a non-member cannot read another workspace's billing state",
    outsiderBlocked.ok,
    outsiderBlocked.error
  )

  const internalHelper = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select public.workspace_plan_is_paid($1)", [
          paid.workspaceId,
        ])
      }),
    "42501"
  )
  check(
    "the internal helpers are not callable by a merchant",
    internalHelper.ok,
    internalHelper.error
  )

  const sweepAsMerchant = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select public.enforce_subscription_expiry()")
      }),
    "42501"
  )
  check(
    "a merchant cannot run the enforcement sweep",
    sweepAsMerchant.ok,
    sweepAsMerchant.error
  )

  // -------------------------------------------------------------------------
  // Invoices and the offline payment path
  // -------------------------------------------------------------------------

  const billingPlan = await moveToPaidPlan(db, billing.workspaceId)
  const billingSubscriptionId = await db.scalar<string>(
    "select id::text from public.subscriptions where workspace_id = $1",
    [billing.workspaceId]
  )

  const issue = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      const result = await client.query(
        "select public.admin_issue_invoice($1, $2) as id",
        [billing.workspaceId, "renewal due"]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  check("an operator can issue a renewal invoice", issue.ok, issue)
  if (!issue.ok) return
  const invoiceId = issue.value

  const issuedInvoice = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, status::text as status, total_minor, currency,
              period_start, period_end, number
       from public.subscription_invoices where id = $1`,
      [invoiceId]
    )
    return result.rows[0] as {
      id: string
      status: string
      total_minor: number
      currency: string
      period_start: unknown
      period_end: unknown
      number: string
    }
  })
  check(
    "the invoice snapshots a price and opens",
    issuedInvoice.status === "OPEN" &&
      issuedInvoice.total_minor > 0 &&
      typeof issuedInvoice.number === "string",
    issuedInvoice
  )

  const secondInvoice = await db.user(operator.userId, undefined, async (client) => {
    const result = await client.query(
      "select public.admin_issue_invoice($1, $2) as id",
      [billing.workspaceId, "again"]
    )
    return (result.rows[0] as { id: string }).id
  })
  check(
    "issuing the same period twice returns the same invoice",
    secondInvoice === invoiceId,
    { first: invoiceId, second: secondInvoice }
  )

  const outsiderPayment = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select public.admin_record_manual_payment($1, $2, $3, $4)",
          [invoiceId, issuedInvoice.total_minor, "NOT-MINE", "not mine to do"]
        )
      }),
    "42501"
  )
  check("a merchant cannot record a payment", outsiderPayment.ok, outsiderPayment.error)

  const wrongAmount = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_record_manual_payment($1, 1, $2, $3)",
          [invoiceId, "WRONG-1", "wrong amount"]
        )
      }),
    "22023"
  )
  check(
    "a payment that does not match the invoice is refused",
    wrongAmount.ok,
    wrongAmount.error
  )

  const pay = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_record_manual_payment($1, $2, $3, $4)",
        [invoiceId, issuedInvoice.total_minor, "BANK-1", "bank transfer confirmed"]
      )
    })
  )
  const paidInvoice = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, paid_at, paid_source from public.subscription_invoices where id = $1",
      [invoiceId]
    )
    return result.rows[0] as {
      status: string
      paid_at: unknown
      paid_source: string | null
    }
  })
  check(
    "recording the payment marks the invoice paid",
    pay.ok &&
      paidInvoice.status === "PAID" &&
      paidInvoice.paid_source === "MANUAL" &&
      paidInvoice.paid_at !== null,
    { pay, paidInvoice }
  )

  const renewedSubscription = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, suspended_at, current_period_end
       from public.subscriptions where workspace_id = $1`,
      [billing.workspaceId]
    )
    return result.rows[0] as {
      status: string
      suspended_at: unknown
      current_period_end: Date | string
    }
  })
  check(
    "paying the invoice reactivates the subscription to the invoice period",
    renewedSubscription.status === "ACTIVE" &&
      renewedSubscription.suspended_at === null &&
      new Date(renewedSubscription.current_period_end).getTime() >=
        new Date(issuedInvoice.period_end as string | Date).getTime(),
    {
      subscription: renewedSubscription,
      invoiceEnd: issuedInvoice.period_end,
    }
  )

  const attemptRow = await db.service(async (client) => {
    const result = await client.query(
      `select provider_key, status::text as status, amount_minor
       from public.platform_payment_attempts where invoice_id = $1`,
      [invoiceId]
    )
    return result.rows[0] as {
      provider_key: string
      status: string
      amount_minor: number
    } | undefined
  })
  check(
    "the offline payment is recorded in the platform ledger",
    attemptRow?.provider_key === "manual" &&
      attemptRow?.status === "SUCCEEDED" &&
      attemptRow?.amount_minor === issuedInvoice.total_minor,
    attemptRow
  )

  const restoredBlocked = await blocked(db, billing)
  check("access is restored for the workspace's members", restoredBlocked === false, restoredBlocked)

  const summary = await attempt(() =>
    db.user(billing.userId, billing.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.subscription_billing_summary($1)",
        [billing.workspaceId]
      )
      return result.rows[0] as { plan_name: string }
    })
  )
  check(
    "a member can read their own billing summary",
    summary.ok && summary.value.plan_name === billingPlan.name,
    { summary, expected: billingPlan.name }
  )

  const invoiceList = await attempt(() =>
    db.user(billing.userId, billing.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.workspace_invoices($1)",
        [billing.workspaceId]
      )
      return result.rows
    })
  )
  check(
    "a member can list their own invoices",
    invoiceList.ok && invoiceList.value.length >= 1,
    invoiceList
  )

  const invoiceListOutsider = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select * from public.workspace_invoices($1)", [
          billing.workspaceId,
        ])
      }),
    "42501"
  )
  check(
    "a non-member cannot list invoices",
    invoiceListOutsider.ok,
    invoiceListOutsider.error
  )

  const replay = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select public.mark_invoice_paid($1, $2, $3, $4, 'MANUAL')",
        [invoiceId, issuedInvoice.total_minor, issuedInvoice.currency, "BANK-1"]
      )
    })
  )
  check("re-applying a payment to a paid invoice is a no-op", replay.ok, replay)

  const summaryOutsider = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select * from public.subscription_billing_summary($1)", [
          billing.workspaceId,
        ])
      }),
    "42501"
  )
  check(
    "a non-member cannot read the billing summary",
    summaryOutsider.ok,
    summaryOutsider.error
  )

  const auditRows = await db.service(async (client) => {
    const result = await client.query(
      `select action from public.platform_audit_log
       where actor_id = $1 and action = 'billing.manual_payment'`,
      [operator.userId]
    )
    return result.rows
  })
  check(
    "the manual payment is audited with the operator as actor",
    auditRows.length >= 1,
    auditRows
  )

  // -------------------------------------------------------------------------
  // Cancellation is scheduled, reactivation is explicit
  // -------------------------------------------------------------------------

  const cancel = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_cancel_subscription($1, $2)",
        [billing.workspaceId, "not renewing"]
      )
    })
  )
  const cancelled = await db.service(async (client) => {
    const result = await client.query(
      `select cancellation_effective_at, status::text as status
       from public.subscriptions where workspace_id = $1`,
      [billing.workspaceId]
    )
    return result.rows[0] as {
      cancellation_effective_at: unknown
      status: string
    }
  })
  check(
    "cancelling schedules the lapse instead of cutting access immediately",
    cancel.ok &&
      cancelled.cancellation_effective_at !== null &&
      cancelled.status === "ACTIVE",
    { cancel, cancelled }
  )

  const cancelledSweep = await attempt(() =>
    db.service(async (client) => {
      await client.query("select public.ensure_renewal_invoices()")
    })
  )
  const openAfterCancel = await db.service(async (client) => {
    const result = await client.query(
      `select id from public.subscription_invoices
       where subscription_id = $1 and status = 'OPEN'`,
      [billingSubscriptionId]
    )
    return result.rows
  })
  check(
    "a cancelled subscription is not invoiced again",
    cancelledSweep.ok && openAfterCancel.length === 0,
    { cancelledSweep, openAfterCancel }
  )

  await lapsePeriod(db, billing.workspaceId, 30)
  const futureEnd = new Date(Date.now() + 30 * 24 * 3600_000).toISOString()
  const reactivate = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_reactivate_subscription($1, $2, $3)",
        [billing.workspaceId, futureEnd, "paid again"]
      )
    })
  )
  const reactivated = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, suspended_at, cancelled_at, current_period_end
       from public.subscriptions where workspace_id = $1`,
      [billing.workspaceId]
    )
    return result.rows[0] as {
      status: string
      suspended_at: unknown
      cancelled_at: unknown
      current_period_end: Date | string
    }
  })
  check(
    "reactivating clears the lapse and extends the period",
    reactivate.ok &&
      reactivated.status === "ACTIVE" &&
      reactivated.suspended_at === null &&
      reactivated.cancelled_at === null &&
      new Date(reactivated.current_period_end).getTime() >=
        new Date(futureEnd).getTime(),
    { reactivate, reactivated }
  )

  const prepared = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.ensure_renewal_invoices() as prepared"
      )
      return Number((result.rows[0] as { prepared: number }).prepared)
    })
  )
  check(
    "the renewal sweep opens an invoice for a paid workspace",
    prepared.ok && prepared.value >= 1,
    prepared
  )

  finish("billing")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
