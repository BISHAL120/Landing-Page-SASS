/**
 * Reporting pipeline tests.
 *
 * The parts that are easy to get subtly wrong and impossible to see from the
 * dashboard: that a repeated beacon does not double-count, that a rollup run
 * twice changes nothing, that a refunded order leaves revenue, that the
 * retention sweep is bounded, and that one workspace's analytics are invisible
 * to another's member.
 *
 * Every isolation check asserts the absence of an error as well as the absence
 * of rows: a query that failed with a permission error also returns no rows, and
 * treating that as proof of isolation is how a broken policy passes its test.
 *
 *   pnpm legacy:reporting
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "reporting-test-password-1234"
const PLATFORM_DOMAIN = "bikry.store"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
  subdomain: string
  host: string
}

/**
 * A workspace with one published store.
 *
 * Publishing matters: `resolve_storefront` only answers for a published store,
 * so without it every event would be recorded against nothing and the whole
 * suite would pass while measuring an empty table.
 */
async function createFixture(name: string): Promise<Fixture> {
  const email = `reporting-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Reporter` },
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
      workspace_name: `${name} Reporting`,
      workspace_slug: `${name}-rep-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const subdomain = `${name}-rep-${RUN_ID}`

  const { data: store, error: storeError } = await client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: subdomain,
    store_currency: "BDT",
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  // A published store needs a document with at least one section: the resolver
  // only answers for a live store, so without this every event would be recorded
  // against nothing and the suite would pass while measuring an empty table.
  const { data: revision, error: saveError } = await client.rpc("save_page_draft", {
    target_workspace_id: workspace.id,
    target_store_id: store.id,
    page_document: {
      schemaVersion: 1,
      sections: [
        {
          instanceId: `sec_reporting_${RUN_ID}`,
          component: "hero",
          variant: "split",
          version: 1,
          props: { heading: "Reporting" },
        },
      ],
    } as never,
    expected_revision: 0,
    document_schema_version: 1,
  })

  if (saveError) {
    throw new Error(`could not save a draft: ${saveError.message}`)
  }

  const { error: publishError } = await client.rpc("publish_page", {
    target_workspace_id: workspace.id,
    target_store_id: store.id,
    expected_revision: revision as number,
  })

  if (publishError) {
    throw new Error(`could not publish: ${publishError.message}`)
  }

  return {
    userId: created.user.id,
    client,
    workspaceId: workspace.id,
    storeId: store.id,
    subdomain,
    host: `${subdomain}.${PLATFORM_DOMAIN}`,
  }
}

function isoDaysAgo(days: number): string {
  const date = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

  return date.toISOString()
}

function utcDay(daysAgo = 0): string {
  return isoDaysAgo(daysAgo).slice(0, 10)
}

const CONTEXT = {
  visitorKey: `visitor-${RUN_ID}`,
  sessionKey: `session-${RUN_ID}`,
  referrerHost: "www.google.com",
  deviceType: "MOBILE",
  countryCode: "BD",
  consent: { analytics: true },
}

/**
 * One column list, used by both reads of the projection.
 *
 * The idempotency check compares two reads of the same rows, so a column added
 * to one and not the other makes the comparison fail for a reason that has
 * nothing to do with idempotency. Sharing the string is the fix for that.
 */
const STORE_REPORT_COLUMNS =
  "page_views, visitors, product_views, paid_orders, refunded_orders, revenue_by_currency"

function eventBatch(prefix: string, count = 2) {
  return Array.from({ length: count }, (_, index) => ({
    name: "PAGE_VIEW",
    dedupKey: `${prefix}-${RUN_ID}-${index}`,
    occurredAt: new Date().toISOString(),
    path: "/",
  }))
}

async function main() {
  console.log(`Reporting test (${config.target})\n`)

  let owner: Fixture | undefined
  let outsider: Fixture | undefined

  // Mutated by the rollup, so it is put back: a suite that leaves the
  // checkpoint describing its own run would make the next one's freshness
  // figure a lie.
  let checkpoint: { last_day: string | null; last_run_at: string | null; note: string | null } | null =
    null

  try {
    owner = await createFixture("owner")
    outsider = await createFixture("outsider")

    const { data: before } = await admin
      .from("report_checkpoints")
      .select("last_day, last_run_at, note")
      .eq("name", "reporting")
      .maybeSingle()

    checkpoint = before ?? null

    // -----------------------------------------------------------------------
    // Recording
    // -----------------------------------------------------------------------

    const recorded = await admin.rpc("record_storefront_events", {
      target_hostname: owner.host,
      events: eventBatch("pv"),
      event_context: CONTEXT,
    })

    check(
      "events are recorded for a published store",
      recorded.data === 2,
      recorded.error?.message ?? recorded.data
    )

    // -----------------------------------------------------------------------
    // Idempotency
    // -----------------------------------------------------------------------

    const repeated = await admin.rpc("record_storefront_events", {
      target_hostname: owner.host,
      events: eventBatch("pv"),
      event_context: CONTEXT,
    })

    check(
      "a repeated beacon records nothing the second time",
      repeated.data === 0,
      repeated.data
    )

    const { count: storedEvents } = await admin
      .from("storefront_events")
      .select("id", { count: "exact", head: true })
      .eq("store_id", owner.storeId)

    check("exactly one row per event was stored", storedEvents === 2, storedEvents)

    // A product view, so the workspace-level rollup can be checked for the
    // funnel columns and not only for traffic. The workspace aggregate is the
    // merchant's default view, and it silently reporting zero here was a real
    // bug once.
    const viewed = await admin.rpc("record_storefront_events", {
      target_hostname: owner.host,
      events: [
        {
          name: "VIEW_CONTENT",
          dedupKey: `content-${RUN_ID}-0`,
          occurredAt: new Date().toISOString(),
          path: "/",
        },
      ],
      event_context: CONTEXT,
    })

    check("a product view is recorded", viewed.data === 1, viewed.error?.message ?? viewed.data)

    // The referrer category is derived in the database from the host, not
    // accepted from the caller.
    const { data: firstEvent } = await admin
      .from("storefront_events")
      .select("referrer_category, device_type, country_code")
      .eq("store_id", owner.storeId)
      .limit(1)
      .maybeSingle()

    check(
      "the referrer is categorised server-side",
      firstEvent?.referrer_category === "SEARCH",
      firstEvent
    )

    check(
      "the device and country come from the request context",
      firstEvent?.device_type === "MOBILE" && firstEvent?.country_code === "BD",
      firstEvent
    )

    // -----------------------------------------------------------------------
    // Host resolution is the only way in
    // -----------------------------------------------------------------------

    const unknownHost = await admin.rpc("record_storefront_events", {
      target_hostname: "nobody-here.example.com",
      events: eventBatch("unknown"),
      event_context: CONTEXT,
    })

    check(
      "an unknown host records nothing",
      unknownHost.data === 0 && unknownHost.error === null,
      unknownHost.error?.message ?? unknownHost.data
    )

    const oversized = await admin.rpc("record_storefront_events", {
      target_hostname: owner.host,
      events: eventBatch("big", 26),
      event_context: CONTEXT,
    })

    check(
      "a batch beyond the ceiling is refused rather than truncated silently",
      oversized.error !== null,
      oversized.error?.message
    )

    // A visitor who has not granted consent is still stored while the store's
    // mode is the default; the mode is what decides, not the event.
    const { data: settings } = await admin
      .from("store_settings")
      .select("analytics_consent_mode")
      .eq("store_id", owner.storeId)
      .maybeSingle()

    check(
      "a store defaults to the optional consent mode",
      settings?.analytics_consent_mode === "OPTIONAL",
      settings
    )

    // -----------------------------------------------------------------------
    // Commerce source rows
    // -----------------------------------------------------------------------

    const paidInsert = await admin.from("orders").insert({
      workspace_id: owner.workspaceId,
      store_id: owner.storeId,
      status: "PAID",
      currency: "BDT",
      subtotal_minor: 5000,
      total_minor: 5000,
      customer_email: `paid-${RUN_ID}@example.com`,
      idempotency_key: `reporting-paid-${RUN_ID}`,
      paid_at: new Date().toISOString(),
    })

    check(
      "a paid order can be written for the rollup to find",
      paidInsert.error === null,
      paidInsert.error?.message
    )

    const refundedInsert = await admin.from("orders").insert({
      workspace_id: owner.workspaceId,
      store_id: owner.storeId,
      status: "REFUNDED",
      currency: "BDT",
      subtotal_minor: 1000,
      total_minor: 1000,
      customer_email: `refunded-${RUN_ID}@example.com`,
      idempotency_key: `reporting-refunded-${RUN_ID}`,
      paid_at: new Date().toISOString(),
    })

    check(
      "a refunded order keeps its paid_at",
      refundedInsert.error === null,
      refundedInsert.error?.message
    )

    // A second store in the same workspace with revenue on the same day. This is
    // the case that used to abort the whole rollup: the workspace revenue query
    // grouped by store, so two stores produced two rows for one
    // `(workspace_id, day)` key and `on conflict do update` refused the second -
    // rolling back the store-level and provider-level writes with it. Written
    // with the service role so the plan's one-store limit does not stand in the
    // way of constructing the state the rollup has to survive.
    const { data: secondStore, error: secondStoreError } = await admin
      .from("stores")
      .insert({
        workspace_id: owner.workspaceId,
        name: "Second Store",
        subdomain: `second-rep-${RUN_ID}`,
        currency: "BDT",
        created_by: owner.userId,
      })
      .select("id")
      .single()

    check(
      "a second store exists in the workspace",
      secondStoreError === null && Boolean(secondStore),
      secondStoreError?.message
    )

    const secondStoreId = secondStore?.id ?? ""

    // One in the same currency as the first store (the duplicate-key case) and
    // one in another (the merge case).
    const [secondBdt, secondUsd] = await Promise.all([
      admin.from("orders").insert({
        workspace_id: owner.workspaceId,
        store_id: secondStoreId,
        status: "PAID",
        currency: "BDT",
        subtotal_minor: 2000,
        total_minor: 2000,
        customer_email: `second-bdt-${RUN_ID}@example.com`,
        idempotency_key: `reporting-second-bdt-${RUN_ID}`,
        paid_at: new Date().toISOString(),
      }),
      admin.from("orders").insert({
        workspace_id: owner.workspaceId,
        store_id: secondStoreId,
        status: "PAID",
        currency: "USD",
        subtotal_minor: 700,
        total_minor: 700,
        customer_email: `second-usd-${RUN_ID}@example.com`,
        idempotency_key: `reporting-second-usd-${RUN_ID}`,
        paid_at: new Date().toISOString(),
      }),
    ])

    check(
      "the second store has revenue in two currencies",
      secondBdt.error === null && secondUsd.error === null,
      secondBdt.error?.message ?? secondUsd.error?.message
    )

    // -----------------------------------------------------------------------
    // The rollup
    // -----------------------------------------------------------------------

    const from = utcDay(7)
    const to = utcDay(0)

    const rebuilt = await admin.rpc("rebuild_report_daily", { p_from: from, p_to: to })

    check(
      "the rollup runs over a range",
      rebuilt.error === null,
      rebuilt.error?.message
    )

    const { data: storeRows, error: storeRowsError } = await admin
      .from("report_store_daily")
      .select(STORE_REPORT_COLUMNS)
      .eq("store_id", owner.storeId)
      .gte("day", from)
      .lte("day", to)

    const summed = (storeRows ?? []).reduce(
      (totals, row) => ({
        pageViews: totals.pageViews + row.page_views,
        visitors: totals.visitors + row.visitors,
        productViews: totals.productViews + row.product_views,
        paidOrders: totals.paidOrders + row.paid_orders,
        refundedOrders: totals.refundedOrders + row.refunded_orders,
        revenue: {
          ...totals.revenue,
          ...Object.fromEntries(
            Object.entries(row.revenue_by_currency as Record<string, number>).map(
              ([currency, amount]) => [
                currency,
                (totals.revenue[currency] ?? 0) + Number(amount),
              ]
            )
          ),
        },
      }),
      {
        pageViews: 0,
        visitors: 0,
        productViews: 0,
        paidOrders: 0,
        refundedOrders: 0,
        revenue: {} as Record<string, number>,
      }
    )

    check(
      "the rollup counts the stored page views",
      summed.pageViews === 2,
      { rows: storeRows, error: storeRowsError?.message }
    )

    check("the rollup counts one visitor, not two views", summed.visitors === 1, summed)

    check(
      "the rollup counts the stored product views",
      summed.productViews === 1,
      summed
    )

    check(
      "a refunded order is counted as refunded and not as paid",
      summed.paidOrders === 1 && summed.refundedOrders === 1,
      summed
    )

    check(
      "revenue excludes the refunded order",
      summed.revenue.BDT === 5000,
      summed.revenue
    )

    // The workspace level is rolled up from the store rows, so the two cannot
    // disagree about the store.
    const { data: workspaceRows } = await admin
      .from("report_workspace_daily")
      .select("page_views, product_views, revenue_by_currency")
      .eq("workspace_id", owner.workspaceId)
      .gte("day", from)
      .lte("day", to)

    check(
      "the workspace rollup carries the same views",
      (workspaceRows ?? []).reduce((sum, row) => sum + row.page_views, 0) === 2,
      workspaceRows
    )

    // The regression this exists for: the workspace aggregate is the merchant's
    // default view, and it must carry the whole funnel rather than only the
    // columns the store level happens to have.
    check(
      "the workspace rollup carries the funnel columns too",
      (workspaceRows ?? []).reduce((sum, row) => sum + row.product_views, 0) === 1,
      workspaceRows
    )

    // Two stores with revenue on one day. The subquery grouped by store, which
    // produced a second row for the same `(workspace_id, day)` key and aborted
    // the entire rollup - so this is as much about the rebuild above returning no
    // error as about the totals being right. Same currency and different
    // currency are both covered.
    const workspaceRevenue = (workspaceRows ?? []).reduce(
      (totals, row) => {
        const revenue =
          (row as { revenue_by_currency?: Record<string, number> })
            .revenue_by_currency ?? {}

        for (const [currency, amount] of Object.entries(revenue)) {
          totals[currency] = (totals[currency] ?? 0) + Number(amount)
        }

        return totals
      },
      {} as Record<string, number>
    )

    check(
      "two stores' revenue on one day rolls up across currencies",
      workspaceRevenue.BDT === 7000 && workspaceRevenue.USD === 700,
      { revenue: workspaceRevenue, rebuilt: rebuilt.error?.message ?? null }
    )

    // Running it again must change nothing: this is what makes the projections
    // rebuildable rather than merely derived.
    await admin.rpc("rebuild_report_daily", { p_from: from, p_to: to })

    const { data: storeRowsAfter } = await admin
      .from("report_store_daily")
      .select(STORE_REPORT_COLUMNS)
      .eq("store_id", owner.storeId)
      .gte("day", from)
      .lte("day", to)

    check(
      "a second rollup is idempotent",
      JSON.stringify(storeRows) === JSON.stringify(storeRowsAfter),
      { before: storeRows, after: storeRowsAfter }
    )

    const reconciled = await admin.rpc("reconcile_reporting", {
      p_from: from,
      p_to: to,
    })

    check(
      "reconciliation finds no divergence after a rebuild",
      reconciled.data === 0,
      reconciled.error?.message ?? reconciled.data
    )

    // -----------------------------------------------------------------------
    // Isolation
    // -----------------------------------------------------------------------

    // The strict form: the query must succeed and return nothing. A failure is
    // not evidence of isolation, so the error is asserted to be absent.
    const { data: outsiderRows, error: outsiderError } = await outsider.client
      .from("report_store_daily")
      .select("store_id, page_views")
      .eq("store_id", owner.storeId)

    check(
      "another workspace's member reads no rows from this store's report",
      (outsiderRows ?? []).length === 0 && outsiderError === null,
      { rows: outsiderRows, error: outsiderError?.message }
    )

    const { data: outsiderWorkspaceRows, error: outsiderWorkspaceError } =
      await outsider.client
        .from("report_workspace_daily")
        .select("workspace_id")
        .eq("workspace_id", owner.workspaceId)

    check(
      "another workspace's member reads no rows from this workspace's report",
      (outsiderWorkspaceRows ?? []).length === 0 && outsiderWorkspaceError === null,
      outsiderWorkspaceError?.message
    )

    // The raw events have no client grant at all, so either shape is a pass -
    // a permission error or an empty result. What must never happen is a row.
    const { data: ownerRawEvents } = await owner.client
      .from("storefront_events")
      .select("id, visitor_key")
      .eq("store_id", owner.storeId)

    check(
      "a merchant cannot read raw events, even their own",
      (ownerRawEvents ?? []).length === 0,
      ownerRawEvents
    )

    const { data: ownerProviderRows } = await owner.client
      .from("report_payment_provider_daily")
      .select("provider_key")

    check(
      "platform payment reporting is not merchant-readable",
      (ownerProviderRows ?? []).length === 0,
      ownerProviderRows
    )

    // -----------------------------------------------------------------------
    // Entitlement gates
    // -----------------------------------------------------------------------

    const freePlanTraffic = await owner.client.rpc("get_store_traffic", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      p_from: from,
      p_to: to,
    })

    check(
      "the traffic breakdown is refused without the advanced entitlement",
      freePlanTraffic.error?.message.includes("not included in this plan") === true,
      freePlanTraffic.error?.message
    )

    const crossTenantTraffic = await outsider.client.rpc("get_store_traffic", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      p_from: from,
      p_to: to,
    })

    check(
      "the traffic breakdown refuses a non-member",
      crossTenantTraffic.error !== null,
      crossTenantTraffic.error?.message
    )

    // -----------------------------------------------------------------------
    // Retention
    // -----------------------------------------------------------------------

    // Written directly, because the collector clamps `occurred_at` to the last
    // seven days - which is the point of the clamp, and why the prune has to be
    // tested from underneath it.
    const { error: oldEventError } = await admin.from("storefront_events").insert({
      workspace_id: owner.workspaceId,
      store_id: owner.storeId,
      event_name: "PAGE_VIEW",
      occurred_at: isoDaysAgo(40),
      dedup_key: `ancient-${RUN_ID}`,
      visitor_key: `visitor-old-${RUN_ID}`,
      path: "/",
    })

    check(
      "an event older than the retention window can exist",
      oldEventError === null,
      oldEventError?.message
    )

    const pruned = await admin.rpc("prune_reporting")

    check("the retention sweep runs", pruned.error === null, pruned.error?.message)

    const { count: ancientRows } = await admin
      .from("storefront_events")
      .select("id", { count: "exact", head: true })
      .eq("store_id", owner.storeId)
      .eq("dedup_key", `ancient-${RUN_ID}`)

    check("the sweep removes events past the raw retention", ancientRows === 0, ancientRows)

    const { count: keptRows } = await admin
      .from("storefront_events")
      .select("id", { count: "exact", head: true })
      .eq("store_id", owner.storeId)

    check(
      "the sweep keeps events inside the retention window",
      keptRows === 3,
      keptRows
    )
  } finally {
    if (owner) {
      await admin.from("workspaces").delete().eq("id", owner.workspaceId)
      await admin.auth.admin.deleteUser(owner.userId)
    }

    if (outsider) {
      await admin.from("workspaces").delete().eq("id", outsider.workspaceId)
      await admin.auth.admin.deleteUser(outsider.userId)
    }

    if (checkpoint) {
      await admin
        .from("report_checkpoints")
        .update({
          last_day: checkpoint.last_day,
          last_run_at: checkpoint.last_run_at,
          note: checkpoint.note,
        })
        .eq("name", "reporting")
    }
  }

  finish("reporting")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
