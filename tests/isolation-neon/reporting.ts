/**
 * Reporting pipeline — Neon/PGlite port of tests/isolation/reporting.ts.
 */
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"
import {
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

const CONTEXT = {
  visitorKey: "visitor-reporting",
  sessionKey: "session-reporting",
  referrerHost: "www.google.com",
  deviceType: "MOBILE",
  countryCode: "BD",
  consent: { analytics: true },
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
}
function utcDay(daysAgo = 0): string {
  return isoDaysAgo(daysAgo).slice(0, 10)
}

function eventBatch(prefix: string, count = 2) {
  return Array.from({ length: count }, (_, index) => ({
    name: "PAGE_VIEW",
    dedupKey: `reporting-${prefix}-${index}`,
    occurredAt: new Date().toISOString(),
    path: "/",
  }))
}

async function recordEvents(
  db: IsolationDb,
  hostname: string,
  events: unknown[],
  context = CONTEXT
) {
  return attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.record_storefront_events($1, $2::jsonb, $3::jsonb) as accepted",
        [hostname, JSON.stringify(events), JSON.stringify(context)]
      )
      return Number((result.rows[0] as { accepted: number }).accepted)
    })
  )
}

async function createFixture(db: IsolationDb, name: string) {
  const user = await seedUser(db, {
    email: `reporting-${name}@example.com`,
    fullName: `${name} Reporter`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Reporting`,
    slug: `${name}-reporting-workspace`,
  })
  const subdomain = `${name}-reporting`
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain,
    currency: "BDT",
  })

  const saved = await attempt(() =>
    db.user(user.id, workspace.id, async (client) => {
      const result = await client.query(
        "select public.save_page_draft($1, $2, $3::jsonb, 0, 1) as revision",
        [
          workspace.id,
          store.id,
          JSON.stringify({
            schemaVersion: 1,
            sections: [
              {
                instanceId: "sec_reporting",
                component: "hero",
                variant: "split",
                version: 1,
                props: { heading: "Reporting" },
              },
            ],
          }),
        ]
      )
      return (result.rows[0] as { revision: number }).revision
    })
  )
  if (!saved.ok) throw new Error("could not save draft")

  const published = await attempt(() =>
    db.user(user.id, workspace.id, async (client) => {
      await client.query("select public.publish_page($1, $2, $3)", [
        workspace.id,
        store.id,
        saved.value,
      ])
    })
  )
  if (!published.ok) throw new Error("could not publish")

  return {
    userId: user.id,
    workspaceId: workspace.id,
    storeId: store.id,
    subdomain,
    host: `${subdomain}.${PLATFORM_DOMAIN}`,
  }
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const outsider = await createFixture(db, "outsider")

  // -------------------------------------------------------------------------
  // Recording
  // -------------------------------------------------------------------------

  const recorded = await recordEvents(db, owner.host, eventBatch("pv"))
  check(
    "events are recorded for a published store",
    recorded.ok && recorded.value === 2,
    recorded
  )

  const repeated = await recordEvents(db, owner.host, eventBatch("pv"))
  check(
    "a repeated beacon records nothing the second time",
    repeated.ok && repeated.value === 0,
    repeated
  )

  const storedEvents = await db.scalar<number>(
    "select count(*)::int from public.storefront_events where store_id = $1",
    [owner.storeId]
  )
  check("exactly one row per event was stored", storedEvents === 2, storedEvents)

  const viewed = await recordEvents(db, owner.host, [
    {
      name: "VIEW_CONTENT",
      dedupKey: "reporting-content-0",
      occurredAt: new Date().toISOString(),
      path: "/",
    },
  ])
  check(
    "a product view is recorded",
    viewed.ok && viewed.value === 1,
    viewed
  )

  const firstEvent = await db.service(async (client) => {
    const result = await client.query(
      `select referrer_category::text as referrer_category, device_type, country_code
       from public.storefront_events where store_id = $1 limit 1`,
      [owner.storeId]
    )
    return result.rows[0] as {
      referrer_category: string
      device_type: string
      country_code: string
    }
  })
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

  // -------------------------------------------------------------------------
  // Host resolution is the only way in
  // -------------------------------------------------------------------------

  const unknownHost = await recordEvents(
    db,
    "nobody-here.example.com",
    eventBatch("unknown")
  )
  check(
    "an unknown host records nothing",
    unknownHost.ok && unknownHost.value === 0,
    unknownHost
  )

  const oversized = await recordEvents(db, owner.host, eventBatch("big", 26))
  check(
    "a batch beyond the ceiling is refused rather than truncated silently",
    !oversized.ok,
    oversized
  )

  const settings = await db.service(async (client) => {
    const result = await client.query(
      "select analytics_consent_mode::text as analytics_consent_mode from public.store_settings where store_id = $1",
      [owner.storeId]
    )
    return result.rows[0] as { analytics_consent_mode: string }
  })
  check(
    "a store defaults to the optional consent mode",
    settings?.analytics_consent_mode === "OPTIONAL",
    settings
  )

  // -------------------------------------------------------------------------
  // Commerce source rows
  // -------------------------------------------------------------------------

  const paidInsert = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        `insert into public.orders
           (workspace_id, store_id, status, currency, subtotal_minor, total_minor,
            customer_email, idempotency_key, paid_at)
         values ($1, $2, 'PAID', 'BDT', 5000, 5000, 'paid@example.com',
                 'reporting-paid', now())`,
        [owner.workspaceId, owner.storeId]
      )
    })
  )
  check(
    "a paid order can be written for the rollup to find",
    paidInsert.ok,
    paidInsert
  )

  const refundedInsert = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        `insert into public.orders
           (workspace_id, store_id, status, currency, subtotal_minor, total_minor,
            customer_email, idempotency_key, paid_at)
         values ($1, $2, 'REFUNDED', 'BDT', 1000, 1000, 'refunded@example.com',
                 'reporting-refunded', now())`,
        [owner.workspaceId, owner.storeId]
      )
    })
  )
  check(
    "a refunded order keeps its paid_at",
    refundedInsert.ok,
    refundedInsert
  )

  const secondStore = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `insert into public.stores (workspace_id, name, subdomain, currency, created_by)
         values ($1, 'Second Store', 'second-reporting', 'BDT', $2)
         returning id::text as id`,
        [owner.workspaceId, owner.userId]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  check(
    "a second store exists in the workspace",
    secondStore.ok && Boolean(secondStore.value),
    secondStore
  )
  if (!secondStore.ok) return
  const secondStoreId = secondStore.value

  const secondOrders = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        `insert into public.orders
           (workspace_id, store_id, status, currency, subtotal_minor, total_minor,
            customer_email, idempotency_key, paid_at)
         values ($1, $2, 'PAID', 'BDT', 2000, 2000, 'second-bdt@example.com',
                 'reporting-second-bdt', now())`,
        [owner.workspaceId, secondStoreId]
      )
      await client.query(
        `insert into public.orders
           (workspace_id, store_id, status, currency, subtotal_minor, total_minor,
            customer_email, idempotency_key, paid_at)
         values ($1, $2, 'PAID', 'USD', 700, 700, 'second-usd@example.com',
                 'reporting-second-usd', now())`,
        [owner.workspaceId, secondStoreId]
      )
    })
  )
  check(
    "the second store has revenue in two currencies",
    secondOrders.ok,
    secondOrders
  )

  // -------------------------------------------------------------------------
  // The rollup
  // -------------------------------------------------------------------------

  const from = utcDay(7)
  const to = utcDay(0)
  const rebuilt = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select * from public.rebuild_report_daily($1::date, $2::date)",
        [from, to]
      )
    })
  )
  check("the rollup runs over a range", rebuilt.ok, rebuilt)

  const storeRows = await db.service(async (client) => {
    const result = await client.query(
      `select page_views, visitors, product_views, paid_orders, refunded_orders,
              revenue_by_currency
       from public.report_store_daily
       where store_id = $1 and day >= $2::date and day <= $3::date
       order by day`,
      [owner.storeId, from, to]
    )
    return result.rows as {
      page_views: number
      visitors: number
      product_views: number
      paid_orders: number
      refunded_orders: number
      revenue_by_currency: Record<string, number>
    }[]
  })
  const summed = storeRows.reduce(
    (totals, row) => ({
      pageViews: totals.pageViews + Number(row.page_views),
      visitors: totals.visitors + Number(row.visitors),
      productViews: totals.productViews + Number(row.product_views),
      paidOrders: totals.paidOrders + Number(row.paid_orders),
      refundedOrders: totals.refundedOrders + Number(row.refunded_orders),
      revenue: {
        ...totals.revenue,
        ...Object.fromEntries(
          Object.entries(row.revenue_by_currency ?? {}).map(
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
    { rows: storeRows }
  )
  check(
    "the rollup counts one visitor, not two views",
    summed.visitors === 1,
    summed
  )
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

  const workspaceRows = await db.service(async (client) => {
    const result = await client.query(
      `select page_views, product_views, revenue_by_currency
       from public.report_workspace_daily
       where workspace_id = $1 and day >= $2::date and day <= $3::date
       order by day`,
      [owner.workspaceId, from, to]
    )
    return result.rows as {
      page_views: number
      product_views: number
      revenue_by_currency: Record<string, number>
    }[]
  })
  check(
    "the workspace rollup carries the same views",
    workspaceRows.reduce((sum, row) => sum + Number(row.page_views), 0) === 2,
    workspaceRows
  )
  check(
    "the workspace rollup carries the funnel columns too",
    workspaceRows.reduce((sum, row) => sum + Number(row.product_views), 0) === 1,
    workspaceRows
  )
  const workspaceRevenue = workspaceRows.reduce(
    (totals, row) => {
      for (const [currency, amount] of Object.entries(
        row.revenue_by_currency ?? {}
      )) {
        totals[currency] = (totals[currency] ?? 0) + Number(amount)
      }
      return totals
    },
    {} as Record<string, number>
  )
  check(
    "two stores' revenue on one day rolls up across currencies",
    workspaceRevenue.BDT === 7000 && workspaceRevenue.USD === 700,
    { revenue: workspaceRevenue }
  )

  await db.service(async (client) => {
    await client.query(
      "select * from public.rebuild_report_daily($1::date, $2::date)",
      [from, to]
    )
  })
  const storeRowsAfter = await db.service(async (client) => {
    const result = await client.query(
      `select page_views, visitors, product_views, paid_orders, refunded_orders,
              revenue_by_currency
       from public.report_store_daily
       where store_id = $1 and day >= $2::date and day <= $3::date
       order by day`,
      [owner.storeId, from, to]
    )
    return result.rows
  })
  check(
    "a second rollup is idempotent",
    JSON.stringify(storeRows) === JSON.stringify(storeRowsAfter),
    { before: storeRows, after: storeRowsAfter }
  )

  const reconciled = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.reconcile_reporting($1::date, $2::date) as divergence",
        [from, to]
      )
      return Number((result.rows[0] as { divergence: number }).divergence)
    })
  )
  check(
    "reconciliation finds no divergence after a rebuild",
    reconciled.ok && reconciled.value === 0,
    reconciled
  )

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  const outsiderRows = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select store_id, page_views from public.report_store_daily where store_id = $1",
        [owner.storeId]
      )
      return result.rows
    })
  )
  check(
    "another workspace's member reads no rows from this store's report",
    outsiderRows.ok && outsiderRows.value.length === 0,
    outsiderRows
  )

  const outsiderWorkspaceRows = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select workspace_id from public.report_workspace_daily where workspace_id = $1",
        [owner.workspaceId]
      )
      return result.rows
    })
  )
  check(
    "another workspace's member reads no rows from this workspace's report",
    outsiderWorkspaceRows.ok && outsiderWorkspaceRows.value.length === 0,
    outsiderWorkspaceRows
  )

  const ownerRawEvents = await db.user(
    owner.userId,
    owner.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id, visitor_key from public.storefront_events where store_id = $1",
        [owner.storeId]
      )
      return result.rows
    }
  )
  check(
    "a merchant cannot read raw events, even their own",
    ownerRawEvents.length === 0,
    ownerRawEvents
  )

  const ownerProviderRows = await db.user(
    owner.userId,
    owner.workspaceId,
    async (client) => {
      const result = await client.query(
        "select provider_key from public.report_payment_provider_daily"
      )
      return result.rows
    }
  )
  check(
    "platform payment reporting is not merchant-readable",
    ownerProviderRows.length === 0,
    ownerProviderRows
  )

  // -------------------------------------------------------------------------
  // Entitlement gates
  // -------------------------------------------------------------------------

  const freePlanTraffic = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query(
        "select * from public.get_store_traffic($1, $2, $3::date, $4::date)",
        [owner.workspaceId, owner.storeId, from, to]
      )
    })
  )
  check(
    "the traffic breakdown is refused without the advanced entitlement",
    !freePlanTraffic.ok &&
      freePlanTraffic.message.includes("not included in this plan"),
    freePlanTraffic
  )

  const crossTenantTraffic = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      await client.query(
        "select * from public.get_store_traffic($1, $2, $3::date, $4::date)",
        [owner.workspaceId, owner.storeId, from, to]
      )
    })
  )
  check(
    "the traffic breakdown refuses a non-member",
    !crossTenantTraffic.ok,
    crossTenantTraffic
  )

  // -------------------------------------------------------------------------
  // Retention
  // -------------------------------------------------------------------------

  const oldEvent = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        `insert into public.storefront_events
           (workspace_id, store_id, event_name, occurred_at, dedup_key,
            visitor_key, path)
         values ($1, $2, 'PAGE_VIEW', now() - interval '40 days',
                 'ancient-reporting', 'visitor-old', '/')`,
        [owner.workspaceId, owner.storeId]
      )
    })
  )
  check(
    "an event older than the retention window can exist",
    oldEvent.ok,
    oldEvent
  )

  const pruned = await attempt(() =>
    db.service(async (client) => {
      await client.query("select * from public.prune_reporting()")
    })
  )
  check("the retention sweep runs", pruned.ok, pruned)

  const ancientRows = await db.scalar<number>(
    "select count(*)::int from public.storefront_events where store_id = $1 and dedup_key = 'ancient-reporting'",
    [owner.storeId]
  )
  check(
    "the sweep removes events past the raw retention",
    ancientRows === 0,
    ancientRows
  )

  const keptRows = await db.scalar<number>(
    "select count(*)::int from public.storefront_events where store_id = $1",
    [owner.storeId]
  )
  check(
    "the sweep keeps events inside the retention window",
    keptRows === 3,
    keptRows
  )

  finish("reporting")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
