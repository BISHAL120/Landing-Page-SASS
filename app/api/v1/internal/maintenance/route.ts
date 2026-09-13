import { NextResponse, type NextRequest } from "next/server"

import { drainOutbox } from "@/lib/notifications/dispatch"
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
 * - `drainOutbox` delivers the notifications every payment and refund queues.
 *   This one is not tidiness: without a caller, a merchant is never told they
 *   made a sale.
 *
 * Deliberately a route rather than a Worker cron handler. Cloudflare's scheduled
 * triggers would need a second Worker entry point alongside the one OpenNext
 * generates; a URL works with a Cron Trigger, a GitHub Action, or `curl` from a
 * laptop, and it can be tested without deploying.
 *
 * Authenticated by a shared secret, not by a session: a cron has no user. The
 * comparison is constant-time because a secret checked with `===` leaks its
 * prefix to anyone willing to measure.
 */

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.MAINTENANCE_SECRET

  // No secret configured means the endpoint is closed, not open. An
  // unauthenticated maintenance route would let anyone suspend subscriptions.
  if (!secret) {
    return false
  }

  const header = request.headers.get("authorization") ?? ""
  const presented = header.startsWith("Bearer ") ? header.slice(7) : ""

  const expected = new TextEncoder().encode(secret)
  const actual = new TextEncoder().encode(presented)

  if (expected.length !== actual.length) {
    return false
  }

  // Compared byte by byte with no early exit. `a === b` on a secret stops at the
  // first difference, so the time it takes to reject tells an attacker how much
  // of the value they guessed correctly. Written out rather than using the
  // Workers-specific `crypto.subtle.timingSafeEqual`, which the DOM type
  // definitions do not know about and which would not run on Node.
  let difference = 0

  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected[index]! ^ actual[index]!
  }

  return difference === 0
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    // 404 rather than 401: an unauthenticated caller learns nothing about
    // whether this endpoint exists.
    return new NextResponse("Not found", { status: 404 })
  }

  const supabase = createServiceClient()

  const [expiry, renewal, abandoned, outbox] = await Promise.all([
    supabase.rpc("enforce_subscription_expiry"),
    supabase.rpc("ensure_renewal_invoices"),
    supabase.rpc("expire_abandoned_orders"),
    // Never throws: a failed delivery is recorded against its event and retried
    // with backoff, and one provider outage must not stop the other sweeps.
    drainOutbox(),
  ])

  if (expiry.error || renewal.error || abandoned.error) {
    console.error(
      "[maintenance] sweep failed:",
      expiry.error?.message ?? renewal.error?.message ?? abandoned.error?.message
    )

    return NextResponse.json(
      {
        error: "A sweep failed",
        subscriptions: expiry.error?.message ?? null,
        invoices: renewal.error?.message ?? null,
        orders: abandoned.error?.message ?? null,
      },
      { status: 500 }
    )
  }

  return NextResponse.json({
    suspendedSubscriptions: expiry.data ?? 0,
    preparedInvoices: renewal.data ?? 0,
    cancelledOrders: abandoned.data ?? 0,
    outbox,
  })
}
