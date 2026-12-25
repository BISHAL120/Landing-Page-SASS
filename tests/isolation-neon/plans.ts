/**
 * Plan changes and subscription payments — Neon/PGlite port of
 * tests/isolation/plans.ts.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type Fixture = {
  userId: string
  workspaceId: string
  slug: string
}

async function createFixture(
  db: IsolationDb,
  name: string,
  plan?: { key: string; interval: "MONTHLY" | "YEARLY" }
): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `plan-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const slug = `${name}-plan-workspace`
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Co`,
    slug,
    planKey: plan?.key ?? "FREE",
    interval: plan?.interval ?? "MONTHLY",
  })
  return { userId: user.id, workspaceId: workspace.id, slug }
}

async function subscriptionOf(db: IsolationDb, workspaceId: string) {
  const row = await db.service(async (client) => {
    const result = await client.query(
      `select s.status::text as status, s.billing_interval::text as billing_interval,
              s.current_period_start, s.current_period_end,
              s.scheduled_plan_version_id::text as scheduled_plan_version_id,
              s.scheduled_change_at, pv.version, p.key as plan_key
       from public.subscriptions s
       join public.plan_versions pv on pv.id = s.plan_version_id
       join public.plans p on p.id = pv.plan_id
       where s.workspace_id = $1`,
      [workspaceId]
    )
    return result.rows[0] as
      | {
          status: string
          billing_interval: string
          current_period_start: Date | string
          current_period_end: Date | string
          scheduled_plan_version_id: string | null
          scheduled_change_at: Date | string | null
          version: number
          plan_key: string
        }
      | undefined
  })
  if (!row) return null
  return { ...row, planKey: row.plan_key }
}

async function openInvoice(db: IsolationDb, workspaceId: string) {
  const row = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, number, status::text as status, currency,
              total_minor, period_start, period_end
       from public.subscription_invoices
       where workspace_id = $1 and status = 'OPEN'
       limit 1`,
      [workspaceId]
    )
    return result.rows[0] as
      | {
          id: string
          number: string
          status: string
          currency: string
          total_minor: number
          period_start: Date | string
          period_end: Date | string
        }
      | undefined
  })
  return row ?? null
}

const changePlan = (
  db: IsolationDb,
  fixture: Fixture,
  planKey: string,
  interval: "MONTHLY" | "YEARLY"
) =>
  attempt(() =>
    db.user(fixture.userId, fixture.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.change_workspace_plan($1, $2, $3::public.plan_interval)",
        [fixture.workspaceId, planKey, interval]
      )
      return result.rows[0] as {
        outcome: string
        status: string | null
        amount_minor: number | null
      }
    })
  )

withIsolationDb(async (db) => {
  // -------------------------------------------------------------------------
  // Creating on a chosen plan
  // -------------------------------------------------------------------------

  const paid = await createFixture(db, "paid", {
    key: "STANDARD",
    interval: "YEARLY",
  })
  const free = await createFixture(db, "free")
  const outsider = await createFixture(db, "outsider")

  const trial = await subscriptionOf(db, paid.workspaceId)
  const trialDays =
    (new Date(trial!.current_period_end).getTime() -
      new Date(trial!.current_period_start).getTime()) /
    86_400_000
  check(
    "a workspace created on a paid plan starts on a trial",
    trial?.status === "TRIALING",
    trial
  )
  check("the trial is 14 days whatever the interval", Math.round(trialDays) === 14, trialDays)
  check(
    "the chosen interval is recorded",
    trial?.billing_interval === "YEARLY",
    trial?.billing_interval
  )

  const invoice = await openInvoice(db, paid.workspaceId)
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
  check(
    "the invoice covers the first period after the trial",
    invoice !== null &&
      trial !== null &&
      new Date(invoice.period_start).getTime() >=
        new Date(trial.current_period_end).getTime(),
    { invoice, trialEnd: trial?.current_period_end }
  )

  const storeLimit = await db.user(paid.userId, paid.workspaceId, async (client) => {
    const result = await client.query(
      "select public.get_limit($1, 'stores.max') as value",
      [paid.workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check("the plan's limits apply to the new workspace", storeLimit === 3, storeLimit)

  const freeInvoice = await openInvoice(db, free.workspaceId)
  check("a free workspace is created with nothing to pay", freeInvoice === null, freeInvoice)

  // -------------------------------------------------------------------------
  // Upgrading
  // -------------------------------------------------------------------------

  const upgraded = await changePlan(db, free, "PREMIUM", "MONTHLY")
  check(
    "an upgrade applies immediately",
    upgraded.ok &&
      upgraded.value.outcome === "APPLIED" &&
      upgraded.value.status === "TRIALING",
    upgraded
  )

  const afterUpgrade = await subscriptionOf(db, free.workspaceId)
  check(
    "the subscription is on the new plan",
    afterUpgrade?.planKey === "PREMIUM",
    afterUpgrade
  )

  const upgradedLimit = await db.user(free.userId, free.workspaceId, async (client) => {
    const result = await client.query(
      "select public.get_limit($1, 'stores.max') as value",
      [free.workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check(
    "the limits propagate without re-provisioning",
    upgradedLimit === 20,
    upgradedLimit
  )

  const unchanged = await changePlan(db, free, "PREMIUM", "MONTHLY")
  check(
    "choosing the plan you are on is a no-op",
    unchanged.ok && unchanged.value.outcome === "UNCHANGED",
    unchanged
  )

  const openAfterUpgrade = await openInvoice(db, free.workspaceId)
  check(
    "the upgrade leaves exactly one open invoice",
    openAfterUpgrade?.total_minor === 990000,
    openAfterUpgrade
  )

  // -------------------------------------------------------------------------
  // Downgrading
  // -------------------------------------------------------------------------

  const downgraded = await changePlan(db, free, "STANDARD", "MONTHLY")
  check(
    "a downgrade is scheduled rather than applied",
    downgraded.ok && downgraded.value.outcome === "SCHEDULED",
    downgraded
  )

  const afterSchedule = await subscriptionOf(db, free.workspaceId)
  check(
    "nothing changed yet",
    afterSchedule?.planKey === "PREMIUM" &&
      afterSchedule?.scheduled_plan_version_id !== null,
    afterSchedule
  )
  check(
    "the invoice for the declined period is cancelled",
    (await openInvoice(db, free.workspaceId)) === null
  )

  await db.service(async (client) => {
    await client.query(
      "update public.subscriptions set scheduled_change_at = now() - interval '1 minute' where workspace_id = $1",
      [free.workspaceId]
    )
  })
  const appliedSweep = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.apply_scheduled_plan_changes() as applied"
      )
      return Number((result.rows[0] as { applied: number }).applied)
    })
  )
  check(
    "the sweep applies a due change",
    appliedSweep.ok && appliedSweep.value >= 1,
    appliedSweep
  )

  const afterApply = await subscriptionOf(db, free.workspaceId)
  check(
    "the subscription moves and the schedule is cleared",
    afterApply?.planKey === "STANDARD" &&
      afterApply?.scheduled_plan_version_id === null,
    afterApply
  )
  check(
    "the new period is billed, not free",
    (await openInvoice(db, free.workspaceId))?.total_minor === 290000
  )

  // -------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------

  const foreignTarget = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      await client.query(
        "select * from public.change_workspace_plan($1, 'PREMIUM', 'MONTHLY')",
        [paid.workspaceId]
      )
    })
  )
  check(
    "a non-member cannot change another workspace's plan",
    !foreignTarget.ok,
    foreignTarget
  )

  const anonymous = await attempt(() =>
    db.publicActor(async (client) => {
      await client.query(
        "select * from public.change_workspace_plan($1, 'PREMIUM', 'MONTHLY')",
        [paid.workspaceId]
      )
    })
  )
  check(
    "an anonymous caller cannot change a plan",
    !anonymous.ok,
    anonymous
  )

  // -------------------------------------------------------------------------
  // Paying an invoice
  // -------------------------------------------------------------------------

  const payable = await openInvoice(db, free.workspaceId)
  if (!payable) throw new Error("no payable invoice")

  const attemptResult = await attempt(() =>
    db.user(free.userId, free.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.create_platform_payment_attempt($1, $2, $3, $4, $5)",
        [
          payable.id,
          "manual_test",
          "plans-test-1",
          "https://example.com/billing?payment=return",
          "https://example.com/billing?payment=cancelled",
        ]
      )
      return result.rows[0] as {
        id: string
        amount_minor: number
        currency: string
      }
    })
  )
  check(
    "an attempt is opened for the invoice's own amount",
    attemptResult.ok &&
      attemptResult.value.amount_minor === 290000 &&
      attemptResult.value.currency === "BDT",
    attemptResult
  )
  if (!attemptResult.ok) return
  const paymentAttempt = attemptResult.value

  await db.user(free.userId, free.workspaceId, async (client) => {
    await client.query(
      "select public.mark_platform_payment_attempt_pending($1, $2, '{}'::jsonb)",
      [paymentAttempt.id, "plans-ref-1"]
    )
  })

  const mismatched = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_platform_payment_result(
           'manual_test', 'plans-evt-a-1', 'plans-ref-1', 'SUCCEEDED', 1, 'BDT',
           'test.payment.succeeded', '{}'::jsonb
         )`
      )
      return result.rows[0] as {
        applied: boolean
        rejection_reason: string | null
      }
    })
  )
  check(
    "a mismatched amount is refused",
    mismatched.ok &&
      mismatched.value.applied === false &&
      mismatched.value.rejection_reason !== null,
    mismatched
  )

  await db.service(async (client) => {
    await client.query(
      "update public.platform_payment_attempts set status = 'PENDING' where id = $1",
      [paymentAttempt.id]
    )
  })

  const settled = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_platform_payment_result(
           'manual_test', 'plans-evt-b-1', 'plans-ref-1', 'SUCCEEDED', 290000, 'BDT',
           'test.payment.succeeded', '{}'::jsonb
         )`
      )
      return result.rows[0] as {
        applied: boolean
        subscription_status: string | null
      }
    })
  )
  check(
    "a matching payment settles the invoice",
    settled.ok &&
      settled.value.applied === true &&
      settled.value.subscription_status === "ACTIVE",
    settled
  )

  const paidInvoice = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, paid_at from public.subscription_invoices where id = $1",
      [payable.id]
    )
    return result.rows[0] as { status: string; paid_at: unknown }
  })
  check(
    "the invoice is PAID",
    paidInvoice.status === "PAID" && paidInvoice.paid_at !== null,
    paidInvoice
  )

  const repeated = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.apply_platform_payment_result(
           'manual_test', 'plans-evt-b-1', 'plans-ref-1', 'SUCCEEDED', 290000, 'BDT',
           'test.payment.succeeded', '{}'::jsonb
         )`
      )
      return result.rows[0] as { applied: boolean }
    })
  )
  check(
    "the same provider event is applied only once",
    repeated.ok && repeated.value.applied === false,
    repeated
  )

  const paidCount = await db.scalar<number>(
    "select count(*)::int from public.subscription_invoices where workspace_id = $1 and status = 'PAID'",
    [free.workspaceId]
  )
  check("exactly one invoice was paid", paidCount === 1, paidCount)

  // -------------------------------------------------------------------------
  // A free workspace never lapses
  // -------------------------------------------------------------------------

  const other = await createFixture(db, "lapsing")
  await changePlan(db, other, "STANDARD", "MONTHLY")

  await db.service(async (client) => {
    await client.query(
      `update public.subscriptions
       set current_period_start = now() - interval '40 days',
           current_period_end = now() - interval '30 days'
       where workspace_id = $1`,
      [other.workspaceId]
    )
  })
  const suspended = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.enforce_subscription_expiry() as suspended"
      )
      return Number((result.rows[0] as { suspended: number }).suspended)
    })
  )
  check(
    "a lapsed paid trial is suspended",
    suspended.ok && suspended.value >= 1,
    suspended
  )

  const otherBlocked = await db.user(
    other.userId,
    other.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.subscription_access_blocked($1) as blocked",
        [other.workspaceId]
      )
      return (result.rows[0] as { blocked: boolean }).blocked
    }
  )
  check("and the dashboard is blocked", otherBlocked === true, otherBlocked)

  const suspendedUpgrade = await changePlan(db, other, "PREMIUM", "MONTHLY")
  check(
    "a suspended workspace cannot upgrade its way back in",
    !suspendedUpgrade.ok,
    suspendedUpgrade
  )

  await changePlan(db, other, "FREE", "MONTHLY")
  await db.service(async (client) => {
    await client.query(
      "update public.subscriptions set scheduled_change_at = now() - interval '1 minute' where workspace_id = $1",
      [other.workspaceId]
    )
    await client.query("select public.apply_scheduled_plan_changes()")
  })

  const freed = await subscriptionOf(db, other.workspaceId)
  const freedBlocked = await db.user(
    other.userId,
    other.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.subscription_access_blocked($1) as blocked",
        [other.workspaceId]
      )
      return (result.rows[0] as { blocked: boolean }).blocked
    }
  )
  check(
    "moving to the free plan restores access",
    freed?.planKey === "FREE" &&
      freed?.status === "ACTIVE" &&
      freedBlocked === false,
    { plan: freed?.planKey, status: freed?.status, blocked: freedBlocked }
  )

  finish("plans")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
