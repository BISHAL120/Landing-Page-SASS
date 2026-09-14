import { NextResponse, type NextRequest } from "next/server"

import { deliverPendingConversions } from "@/lib/conversions/deliver"
import { processDomainOperations } from "@/lib/domains/provision"
import { deliverOutbox } from "@/lib/events/queue"
import { dispatchAlertTransitions, evaluateAlerts } from "@/lib/observability/alerts"
import { getPlatformHealth } from "@/lib/observability/health"
import { createLogger, newRequestId } from "@/lib/observability/log"
import { isAuthorizedInternalRequest } from "@/lib/observability/secret"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * The scheduled maintenance sweeps.
 *
 * Two jobs live here, and neither needs to run often:
 *
 * - `enforce_subscription_expiry` suspends paid subscriptions whose period
 *   lapsed beyond the grace window. The dashboard already refuses access on its
 *   own, so this is not what protects the platform - it is what makes the stored
 *   state agree with what the app believes, so a merchant is told why rather
 *   than finding a dashboard that mysteriously will not load.
 * - `expire_abandoned_orders` releases plan slots held by carts nobody finished.
 *   `create_order` runs it on demand when a limit is actually in the way, so this
 *   is tidiness: without traffic there is nothing to notice, and with traffic the
 *   on-demand sweep is what matters.
 * - `ensure_renewal_invoices` opens the next invoice for each paid workspace, so
 *   there is something to pay before the plan lapses rather than a dashboard that
 *   simply closes one day.
 * - `deliverOutbox` hands the notifications every payment and refund queues to
 *   the queue consumer, or delivers them here when no queue is bound.
 *   This one is not tidiness: without a caller, a merchant is never told they
 *   made a sale. It is also the backstop for the inline dispatch in the write
 *   paths - a batch that failed to publish is still PENDING, and this finds it.
 * - `rebuild_report_daily` recomputes the daily projections for a trailing
 *   window, `reconcile_reporting` checks them against their source, and
 *   `prune_reporting` applies the raw-event and aggregate retention. Reporting
 *   is eventually consistent, so these are what make it converge - and the
 *   reconciliation is what notices when it does not.
 *
 * Deliberately a route rather than a Worker cron handler. Cloudflare's scheduled
 * triggers would need a second Worker entry point alongside the one OpenNext
 * generates; a URL works with a Cron Trigger, a GitHub Action, or `curl` from a
 * laptop, and it can be tested without deploying.
 *
 * Authenticated by a shared secret, not by a session: a cron has no user. The
 * comparison lives in `lib/observability/secret.ts`, shared with the health
 * check so the two cannot drift.
 */

export async function POST(request: NextRequest) {
  // The caller is a scheduler, so there is no request id from a session; the
  // edge's `cf-ray` is the one thing that can be correlated against its logs.
  const log = createLogger({
    component: "maintenance",
    requestId: request.headers.get("cf-ray") ?? newRequestId(),
  })

  if (!isAuthorizedInternalRequest(request)) {
    // 404 rather than 401: an unauthenticated caller learns nothing about
    // whether this endpoint exists.
    return new NextResponse("Not found", { status: 404 })
  }

  const supabase = createServiceClient()

  // Reporting rebuilds a trailing window rather than only today: a refund or a
  // late webhook changes a day that has already been reported on, and the
  // correction has to be able to reach it. UTC, to match `reporting_day`.
  const day = (value: Date) => value.toISOString().slice(0, 10)
  const reportTo = day(new Date())
  const reportFrom = day(new Date(Date.now() - 3 * 24 * 60 * 60 * 1000))

  // Applied first, and on its own - not in the batch below. A scheduled
  // downgrade has to land before renewals are invoiced, or a renewal is priced
  // against the plan the merchant has just left; running it concurrently would
  // make that ordering a race. It was previously not run here at all, which
  // meant a downgrade was held on the subscription forever.
  const planChanges = await supabase.rpc("apply_scheduled_plan_changes")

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
    supabase.rpc("enforce_subscription_expiry"),
    supabase.rpc("ensure_renewal_invoices"),
    supabase.rpc("expire_abandoned_orders"),
    // Never throws: a failed delivery is recorded against its event and retried
    // with backoff, and one provider outage must not stop the other sweeps.
    deliverOutbox(),
    // The other half of the outbox's lease: `deliverOutbox` above puts work on
    // the queue, and this writes off a row whose lease lapsed with its attempts
    // spent - the one state the claim cannot recover from, because it only takes
    // rows that still have an attempt left. Until this exists, such a row sits in
    // PROCESSING forever and the health probe counts it as queued.
    supabase.rpc("dead_letter_orphaned_outbox_events"),
    // The backstop for conversion delivery. A Purchase is queued by the
    // payment trigger and delivered promptly by the consumer; this is what
    // finds anything the consumer missed.
    deliverPendingConversions(),
    supabase.rpc("rebuild_report_daily", { p_from: reportFrom, p_to: reportTo }),
    // Retention. Cheap because both the raw table and the aggregates are
    // indexed by day, and it must run somewhere or the tables only grow.
    supabase.rpc("prune_reporting"),
    supabase.rpc("prune_conversions"),
    // Dead-letters deliveries whose consumer died after claiming them, so the
    // attempt ceiling actually surfaces a failure instead of a stuck PENDING.
    supabase.rpc("expire_dead_conversion_deliveries"),
    // The deferred Cloudflare for SaaS step. A no-op when the deployment has no
    // credentials, so a request is recorded and simply waits rather than failing.
    processDomainOperations(),
  ])

  // Reconciled after the rollup rather than beside it: it compares the
  // projections against their source, so it has to see the rebuild that just
  // happened. Running them together would also race on the checkpoint note.
  const reconcile = await supabase.rpc("reconcile_reporting", {
    p_from: reportFrom,
    p_to: reportTo,
  })

  // Health is read after the sweeps so it sees the work they just did, and the
  // alert ledger is reconciled against it. Evaluation is where the transition
  // happens; the webhook is a no-op when nothing is configured, and neither can
  // throw - an alerting fault must not fail the sweep that does the work.
  const health = await getPlatformHealth(supabase)
  const alertTransitions = await evaluateAlerts(supabase, health)
  const alertDispatch = await dispatchAlertTransitions(alertTransitions)

  if (
    expiry.error ||
    renewal.error ||
    abandoned.error ||
    planChanges.error
  ) {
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

  // One structured line per sweep, so a scheduler's log is enough to see what
  // ran and what it did without reading the response body.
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
      // Rows whose lease lapsed with their attempts spent: written off so they
      // are visible as dead letters instead of counting as queued forever.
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
      rollup: rollup.error?.message ?? (rollup.data?.[0] ?? null),
      retention: prune.error?.message ?? (prune.data?.[0] ?? null),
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
      // True when no webhook is configured, which is the normal state: the
      // ledger and the operator's alert page are still the record.
      webhookSkipped: alertDispatch.skipped,
    },
  })
}
