/**
 * Entitlements and usage limits — Neon/PGlite port of tests/isolation/entitlements.ts.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  expectCode,
  grantEntitlement,
  planVersion,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

async function fixture(db: IsolationDb, name: string) {
  const user = await seedUser(db, {
    email: `entitlement-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Workspace`,
    slug: `${name}-ent-workspace`,
  })
  return { userId: user.id, email: user.email, workspaceId: workspace.id }
}

withIsolationDb(async (db) => {
  const owner = await fixture(db, "owner")
  const outsider = await fixture(db, "outsider")
  const workspaceId = owner.workspaceId

  // -------------------------------------------------------------------------
  // Provisioning
  // -------------------------------------------------------------------------

  const subscription = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      `select status::text as status, plan_version_id::text as plan_version_id
       from public.subscriptions where workspace_id = $1`,
      [workspaceId]
    )
    return result.rows[0] as { status: string; plan_version_id: string }
  })
  check(
    "creating a workspace provisions an ACTIVE subscription",
    subscription?.status === "ACTIVE",
    subscription
  )

  const registry = await db.service(async (client) => {
    const result = await client.query(
      `select storage_mode::text as storage_mode, provisioning_status::text as provisioning_status
       from public.tenant_databases where workspace_id = $1`,
      [workspaceId]
    )
    return result.rows[0] as {
      storage_mode: string
      provisioning_status: string
    }
  })
  check(
    "tenant registry records SHARED storage as READY",
    registry?.storage_mode === "SHARED" &&
      registry?.provisioning_status === "READY",
    registry
  )

  const periods = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select period_start from public.usage_periods where workspace_id = $1",
      [workspaceId]
    )
    return result.rows
  })
  check("exactly one usage period exists", periods.length === 1, periods)

  // -------------------------------------------------------------------------
  // Plan resolution
  // -------------------------------------------------------------------------

  const freePlan = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select id::text as id, key from public.plans where key = 'FREE'"
    )
    return result.rows[0] as { id: string; key: string }
  })
  check(
    "the Free plan exists in the catalogue",
    freePlan?.key === "FREE",
    freePlan
  )

  const storesLimit = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select public.get_limit($1, 'stores.max') as value",
      [workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check(
    "a new workspace gets the Free store limit of 1",
    storesLimit === 1,
    storesLimit
  )

  const ordersLimit = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select public.get_limit($1, 'orders.monthly') as value",
      [workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check(
    "monthly order limit resolves to 50 on Free",
    ordersLimit === 50,
    ordersLimit
  )

  const basicAnalyticsValue = await db.user(
    owner.userId,
    workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.can_use_feature($1, 'analytics.basic') as value",
        [workspaceId]
      )
      return (result.rows[0] as { value: boolean }).value
    }
  )
  check(
    "Free plan does not grant basic analytics",
    basicAnalyticsValue === false,
    basicAnalyticsValue
  )

  const customDomains = await db.user(owner.userId, workspaceId, async (client) => {
    const result = await client.query(
      "select public.can_use_feature($1, 'domains.custom') as value",
      [workspaceId]
    )
    return (result.rows[0] as { value: boolean }).value
  })
  check(
    "Free plan does not grant custom domains",
    customDomains === false,
    customDomains
  )

  // -------------------------------------------------------------------------
  // Reservation lifecycle
  // -------------------------------------------------------------------------

  const reserve = (workspace: string, userId: string, resourceKey: string, amount: number, key: string) =>
    db.user(userId, workspace, async (client) => {
      const result = await client.query(
        "select public.reserve_usage($1, $2, $3, $4) as id",
        [workspace, resourceKey, amount, key]
      )
      return (result.rows[0] as { id: string }).id
    })

  const usage = (workspace: string, userId: string, resourceKey: string) =>
    db.user(userId, workspace, async (client) => {
      const result = await client.query(
        "select used::text as used, reserved::text as reserved, hard_limit::text as hard_limit, remaining::text as remaining from public.get_usage($1, $2)",
        [workspace, resourceKey]
      )
      const row = result.rows[0] as
        | { used: string; reserved: string; hard_limit: string | null; remaining: string | null }
        | undefined
      return row
        ? {
            used: Number(row.used),
            reserved: Number(row.reserved),
            hard_limit: row.hard_limit === null ? null : Number(row.hard_limit),
            remaining: row.remaining === null ? null : Number(row.remaining),
          }
        : undefined
    })

  const reservationId = await reserve(
    workspaceId,
    owner.userId,
    "orders.monthly",
    3,
    "lifecycle-1"
  )
  const afterReserve = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "reserving holds capacity without consuming it",
    afterReserve?.reserved === 3 && afterReserve.used === 0,
    afterReserve
  )

  const repeatedId = await reserve(
    workspaceId,
    owner.userId,
    "orders.monthly",
    3,
    "lifecycle-1"
  )
  const afterRepeat = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "a retried reservation returns the same id without double-charging",
    repeatedId === reservationId && afterRepeat?.reserved === 3,
    { repeatedId, reservationId, afterRepeat }
  )

  await db.user(owner.userId, workspaceId, async (client) => {
    await client.query(
      "select public.commit_usage($1, $2)",
      [reservationId, "order-lifecycle"]
    )
  })
  const afterCommit = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "committing moves reserved capacity into used",
    afterCommit?.used === 3 && afterCommit.reserved === 0,
    afterCommit
  )

  await db.user(owner.userId, workspaceId, async (client) => {
    await client.query("select public.commit_usage($1)", [reservationId])
  })
  const afterDoubleCommit = await usage(
    workspaceId,
    owner.userId,
    "orders.monthly"
  )
  check(
    "committing twice does not consume the limit twice",
    afterDoubleCommit?.used === 3,
    afterDoubleCommit
  )

  const releaseId = await reserve(
    workspaceId,
    owner.userId,
    "orders.monthly",
    10,
    "release-1"
  )
  await db.user(owner.userId, workspaceId, async (client) => {
    await client.query("select public.release_usage($1)", [releaseId])
  })
  const afterRelease = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "releasing returns the held capacity",
    afterRelease?.reserved === 0 && afterRelease.used === 3,
    afterRelease
  )

  // -------------------------------------------------------------------------
  // Limits are actually enforced
  // -------------------------------------------------------------------------

  const overLimit = await expectCode(
    () => reserve(workspaceId, owner.userId, "orders.monthly", 1000, "over-1"),
    "P0003"
  )
  check("a reservation beyond the limit is refused", overLimit.ok, overLimit.error)

  // -------------------------------------------------------------------------
  // Concurrency (serialised on PGlite's single connection; same last-unit
  // invariant against the row-locked counter)
  // -------------------------------------------------------------------------

  const contenders: Array<{ ok: boolean; code?: string }> = []
  for (let index = 0; index < 20; index += 1) {
    const result = await attempt(() =>
      reserve(
        workspaceId,
        owner.userId,
        "stores.max",
        1,
        `race-${index}`
      )
    )
    contenders.push(result.ok ? { ok: true } : { ok: false, code: result.code })
  }
  const winners = contenders.filter((result) => result.ok)
  check(
    "contending reservations cannot exceed the limit",
    winners.length === 1,
    { winners: winners.length, errors: contenders.filter((r) => !r.ok).length }
  )

  const storeUsage = await usage(workspaceId, owner.userId, "stores.max")
  check(
    "the store counter reflects exactly one held unit",
    storeUsage?.reserved === 1,
    storeUsage
  )

  // -------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------

  const outsiderReserve = await expectCode(
    () => reserve(workspaceId, outsider.userId, "orders.monthly", 1, "outsider-1"),
    "42501"
  )
  check(
    "a non-member cannot reserve usage in someone else's workspace",
    outsiderReserve.ok,
    outsiderReserve.error
  )

  const outsiderUsage = await attempt(() =>
    usage(workspaceId, outsider.userId, "orders.monthly")
  )
  check(
    "a non-member cannot read usage for someone else's workspace",
    !outsiderUsage.ok,
    outsiderUsage.ok ? outsiderUsage.value : outsiderUsage.code
  )

  const outsiderLimit = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select public.get_limit($1, 'orders.monthly') as value",
        [workspaceId]
      )
      return result.rows[0]
    })
  )
  check(
    "a non-member cannot read entitlements for someone else's workspace",
    !outsiderLimit.ok,
    outsiderLimit.ok ? outsiderLimit.value : outsiderLimit.code
  )

  // -------------------------------------------------------------------------
  // Lapsed usage period
  // -------------------------------------------------------------------------

  const lapsedAt = new Date(Date.now() - 86_400_000).toISOString()

  await db.service(async (client) => {
    await client.query(
      "update public.usage_counters set period_end = $1 where workspace_id = $2",
      [lapsedAt, workspaceId]
    )
    await client.query(
      "update public.usage_periods set period_end = $1 where workspace_id = $2",
      [lapsedAt, workspaceId]
    )
  })

  const lapsedRead = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "reading usage after the period lapses reports limits, not nothing",
    lapsedRead?.hard_limit === 50,
    lapsedRead
  )

  const afterLapseReservation = await reserve(
    workspaceId,
    owner.userId,
    "orders.monthly",
    1,
    "lapsed-1"
  )
  check(
    "reserving after the period lapses reopens it instead of failing",
    typeof afterLapseReservation === "string",
    afterLapseReservation
  )

  const reopened = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "reopening the same window preserves consumption already recorded",
    reopened?.used === 3 && reopened.reserved === 1,
    reopened
  )

  const afterReopenPeriods = await db.service(async (client) => {
    const result = await client.query(
      `select period_start, closed_at from public.usage_periods where workspace_id = $1`,
      [workspaceId]
    )
    return result.rows as { period_start: unknown; closed_at: unknown }[]
  })
  check(
    "reopening reuses the period rather than creating a duplicate",
    afterReopenPeriods.length === 1 &&
      afterReopenPeriods[0]?.closed_at === null,
    afterReopenPeriods
  )

  const lastMonthStart = new Date()
  lastMonthStart.setUTCDate(1)
  lastMonthStart.setUTCMonth(lastMonthStart.getUTCMonth() - 1)
  lastMonthStart.setUTCHours(0, 0, 0, 0)

  await db.service(async (client) => {
    await client.query(
      `update public.usage_periods
       set period_start = $1, period_end = $2, closed_at = null
       where workspace_id = $3`,
      [lastMonthStart.toISOString(), lapsedAt, workspaceId]
    )
    await client.query(
      `update public.usage_counters
       set period_start = $1, period_end = $2
       where workspace_id = $3`,
      [lastMonthStart.toISOString(), lapsedAt, workspaceId]
    )
  })

  const rolloverError = await attempt(() =>
    reserve(workspaceId, owner.userId, "orders.monthly", 2, "rollover-1")
  )
  const afterRollover = await usage(workspaceId, owner.userId, "orders.monthly")
  check(
    "a month rollover starts a fresh counter with the new period's limit",
    rolloverError.ok &&
      afterRollover?.used === 0 &&
      afterRollover.reserved === 2 &&
      afterRollover.hard_limit === 50,
    { rolloverError, afterRollover }
  )

  const rolloverPeriods = await db.service(async (client) => {
    const result = await client.query(
      `select period_start, closed_at from public.usage_periods
       where workspace_id = $1 order by period_start`,
      [workspaceId]
    )
    return result.rows as { period_start: unknown; closed_at: unknown }[]
  })
  check(
    "a month rollover closes the old period and opens exactly one new one",
    rolloverPeriods.length === 2 &&
      rolloverPeriods[0]?.closed_at !== null &&
      rolloverPeriods[1]?.closed_at === null,
    rolloverPeriods
  )

  // -------------------------------------------------------------------------
  // Anonymous access
  // -------------------------------------------------------------------------

  const anonUsage = await attempt(() =>
    db.publicActor(async (client) => {
      await client.query(
        "select * from public.get_usage($1, 'orders.monthly')",
        [workspaceId]
      )
    })
  )
  check(
    "an anonymous caller cannot read usage",
    !anonUsage.ok,
    anonUsage.ok ? "succeeded" : anonUsage.code
  )

  const anonReserve = await attempt(() =>
    db.publicActor(async (client) => {
      await client.query(
        "select public.reserve_usage($1, 'orders.monthly', 1, 'anon-1')",
        [workspaceId]
      )
    })
  )
  check(
    "an anonymous caller cannot reserve usage",
    !anonReserve.ok,
    anonReserve.ok ? "succeeded" : anonReserve.code
  )

  const serviceUsage = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select * from public.get_usage($1, 'orders.monthly')",
        [workspaceId]
      )
    })
  )
  check(
    "the service role can still read usage",
    serviceUsage.ok,
    serviceUsage.ok ? "ok" : serviceUsage.code
  )

  // -------------------------------------------------------------------------
  // Super-admin grants override the plan
  // -------------------------------------------------------------------------

  await grantEntitlement(db, {
    workspaceId,
    featureKey: "analytics.advanced",
    value: true,
    reason: "automated test grant",
  })

  const grantedAnalytics = await db.user(
    owner.userId,
    workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.can_use_feature($1, 'analytics.advanced') as value",
        [workspaceId]
      )
      return (result.rows[0] as { value: boolean }).value
    }
  )
  check(
    "an active grant overrides the plan",
    grantedAnalytics === true,
    grantedAnalytics
  )

  await db.service(async (client) => {
    await client.query(
      `update public.entitlement_grants set revoked_at = now()
       where workspace_id = $1 and feature_key = $2`,
      [workspaceId, "analytics.advanced"]
    )
  })

  const revokedAnalytics = await db.user(
    owner.userId,
    workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.can_use_feature($1, 'analytics.advanced') as value",
        [workspaceId]
      )
      return (result.rows[0] as { value: boolean }).value
    }
  )
  check(
    "revoking the grant falls back to the plan",
    revokedAnalytics === false,
    revokedAnalytics
  )

  // -------------------------------------------------------------------------
  // Workspace count is limited per account
  // -------------------------------------------------------------------------

  const allowance = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select * from public.workspace_creation_allowance()"
    )
    return result.rows[0] as {
      max_workspaces: number
      workspaces_used: number
      can_create: boolean
    }
  })
  check(
    "a Free account is allowed exactly one workspace",
    allowance?.max_workspaces === 1 &&
      allowance?.workspaces_used === 1 &&
      allowance?.can_create === false,
    allowance
  )

  const secondWorkspace = await expectCode(
    () =>
      createWorkspaceFor(db, {
        userId: owner.userId,
        name: "Owner Second",
        slug: "owner-second",
      }),
    "22023"
  )
  check(
    "a Free account cannot create a second workspace",
    secondWorkspace.ok,
    secondWorkspace.error
  )

  const standardVersion = await planVersion(db, "STANDARD")
  await db.service(async (client) => {
    await client.query(
      "update public.subscriptions set plan_version_id = $1 where workspace_id = $2",
      [standardVersion, workspaceId]
    )
  })

  const upgraded = await attempt(() =>
    createWorkspaceFor(db, {
      userId: owner.userId,
      name: "Owner Second",
      slug: "owner-second",
    })
  )
  check(
    "a paid account can create a second workspace",
    upgraded.ok && typeof upgraded.value.slug === "string",
    upgraded
  )

  finish("entitlements")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
