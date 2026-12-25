import { NextResponse, type NextRequest } from "next/server"

import { deliverPendingConversions } from "@/lib/conversions/deliver"
import { databaseError } from "@/lib/db/errors"
import { rpcOne, rpcScalar, type QueryClient } from "@/lib/db/query"
import { withServiceTransaction } from "@/lib/db/tenant"
import { processDomainOperations } from "@/lib/domains/provision"
import { deliverOutbox } from "@/lib/events/queue"
import { dispatchAlertTransitions, evaluateAlerts } from "@/lib/observability/alerts"
import { getPlatformHealth, type PlatformHealth } from "@/lib/observability/health"
import { createLogger, newRequestId } from "@/lib/observability/log"
import { isAuthorizedInternalRequest } from "@/lib/observability/secret"

type SweepError = { message: string }
type SweepResult<T> = { data: T | null; error: SweepError | null }

async function sweep<T>(run: () => Promise<T | null>): Promise<SweepResult<T>> {
  try {
    return { data: await run(), error: null }
  } catch (error) {
    return { data: null, error: { message: databaseError(error).message } }
  }
}

function serviceScalar(client: QueryClient, fn: string, params: unknown[] = []) {
  return rpcScalar<number | string | null>(client, fn, params)
}

export async function POST(request: NextRequest) {
  const log = createLogger({
    component: "maintenance",
    requestId: request.headers.get("cf-ray") ?? newRequestId(),
  })

  if (!isAuthorizedInternalRequest(request)) {
    return new NextResponse("Not found", { status: 404 })
  }

  const day = (value: Date) => value.toISOString().slice(0, 10)
  const reportTo = day(new Date())
  const reportFrom = day(new Date(Date.now() - 3 * 24 * 60 * 60 * 1000))

  const planChanges = await sweep(() =>
    withServiceTransaction((client) =>
      serviceScalar(client, "apply_scheduled_plan_changes")
    )
  )

  const [
    expiry,
    renewal,
    abandoned,
    outbox,
    orphanedOutbox,
    conversions,
    rollup,
    prune,
    pruneConversions,
    expireDeliveries,
    domains,
  ] = await Promise.all([
    sweep(() =>
      withServiceTransaction((client) =>
        serviceScalar(client, "enforce_subscription_expiry")
      )
    ),
    sweep(() =>
      withServiceTransaction((client) =>
        serviceScalar(client, "ensure_renewal_invoices")
      )
    ),
    sweep(() =>
      withServiceTransaction((client) =>
        serviceScalar(client, "expire_abandoned_orders")
      )
    ),
    deliverOutbox(),
    sweep(() =>
      withServiceTransaction((client) =>
        serviceScalar(client, "dead_letter_orphaned_outbox_events")
      )
    ),
    deliverPendingConversions(),
    sweep(() =>
      withServiceTransaction((client) =>
        rpcOne<Record<string, unknown>>(client, "rebuild_report_daily", [
          reportFrom,
          reportTo,
        ])
      )
    ),
    sweep(() =>
      withServiceTransaction((client) =>
        rpcOne<Record<string, unknown>>(client, "prune_reporting")
      )
    ),
    sweep(() =>
      withServiceTransaction((client) =>
        serviceScalar(client, "prune_conversions")
      )
    ),
    sweep(() =>
      withServiceTransaction((client) =>
        serviceScalar(client, "expire_dead_conversion_deliveries")
      )
    ),
    processDomainOperations(),
  ])

  const reconcile = await sweep(() =>
    withServiceTransaction((client) =>
      serviceScalar(client, "reconcile_reporting", [reportFrom, reportTo])
    )
  )

  let health: PlatformHealth

  try {
    health = await withServiceTransaction((client) =>
      getPlatformHealth(client)
    )
  } catch (error) {
    health = {
      status: "UNKNOWN",
      checkedAt: new Date().toISOString(),
      components: [
        {
          component: "database",
          status: "UNKNOWN",
          detail: `Could not be read: ${databaseError(error).message}`,
          observedAt: null,
        },
      ],
    }
  }

  let alertTransitions: Awaited<ReturnType<typeof evaluateAlerts>> = []

  try {
    alertTransitions = await withServiceTransaction((client) =>
      evaluateAlerts(client, health)
    )
  } catch (error) {
    log.failure("could not evaluate alerts", error)
  }

  const alertDispatch = await dispatchAlertTransitions(alertTransitions)

  if (expiry.error || renewal.error || abandoned.error || planChanges.error) {
    log.failure(
      "a sweep failed",
      expiry.error ?? renewal.error ?? abandoned.error ?? planChanges.error,
      {
        subscriptions: expiry.error?.message ?? null,
        invoices: renewal.error?.message ?? null,
        orders: abandoned.error?.message ?? null,
        planChanges: planChanges.error?.message ?? null,
      }
    )

    return NextResponse.json(
      {
        error: "A sweep failed",
        subscriptions: expiry.error?.message ?? null,
        invoices: renewal.error?.message ?? null,
        orders: abandoned.error?.message ?? null,
        planChanges: planChanges.error?.message ?? null,
      },
      { status: 500 }
    )
  }

  log.info("sweep complete", {
    planChangesApplied: planChanges.data ?? 0,
    suspendedSubscriptions: expiry.data ?? 0,
    preparedInvoices: renewal.data ?? 0,
    cancelledOrders: abandoned.data ?? 0,
    deadLetteredDeliveries: expireDeliveries.data ?? 0,
    outboxClaimed: outbox.claimed,
    outboxOrphansDeadLettered:
      orphanedOutbox.error?.message ?? (orphanedOutbox.data ?? 0),
    conversionsDelivered: conversions.delivered,
    conversionsFailed: conversions.failed,
    reportingDivergentDays: reconcile.error?.message ?? reconcile.data ?? 0,
    health: health.status,
    alertTransitions: alertTransitions.length,
    alertsDispatched: alertDispatch.dispatched,
    domainsProvisioned: domains.provisioned,
    domainsRemoved: domains.removed,
    domainsFailed: domains.failed,
  })

  return NextResponse.json({
    planChangesApplied: planChanges.data ?? 0,
    suspendedSubscriptions: expiry.data ?? 0,
    preparedInvoices: renewal.data ?? 0,
    cancelledOrders: abandoned.data ?? 0,
    outbox: {
      ...outbox,
      orphansDeadLettered:
        orphanedOutbox.error?.message ?? (orphanedOutbox.data ?? 0),
    },
    conversions: {
      delivery: conversions,
      retention: pruneConversions.error?.message ?? (pruneConversions.data ?? 0),
      deadLettered:
        expireDeliveries.error?.message ?? (expireDeliveries.data ?? 0),
    },
    reporting: {
      from: reportFrom,
      to: reportTo,
      rollup: rollup.error?.message ?? (rollup.data ?? null),
      retention: prune.error?.message ?? (prune.data ?? null),
      divergentDays: reconcile.error?.message ?? reconcile.data ?? 0,
    },
    domains,
    health: {
      status: health.status,
      components: health.components,
    },
    alerts: {
      transitions: alertTransitions,
      dispatched: alertDispatch.dispatched,
      webhookSkipped: alertDispatch.skipped,
    },
  })
}
