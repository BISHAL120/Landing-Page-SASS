import { NextResponse, type NextRequest } from "next/server"

import { getPlatformHealth } from "@/lib/observability/health"
import { createLogger, newRequestId } from "@/lib/observability/log"
import { isAuthorizedInternalRequest } from "@/lib/observability/secret"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * The platform's health (requirement 28).
 *
 * A redacted read model rather than raw infrastructure telemetry: queue depth
 * and dead letters, conversion delivery, reporting freshness, subscription
 * enforcement lag, tenant provisioning and domain verification. Each component
 * is checked independently, and one that cannot be read is reported `UNKNOWN`
 * rather than omitted - a check that silently drops a component would look like
 * a healthy platform.
 *
 * `UNHEALTHY` answers 503 so a probe that only looks at the status code still
 * pages; `DEGRADED` and `UNKNOWN` answer 200 with the detail, because both are
 * things to look at rather than an outage.
 *
 * Authenticated by the same shared secret as the maintenance sweep: this is
 * operational telemetry and does not belong on a public address.
 */

export async function GET(request: NextRequest) {
  const log = createLogger({
    component: "health",
    requestId: request.headers.get("cf-ray") ?? newRequestId(),
  })

  if (!isAuthorizedInternalRequest(request)) {
    return new NextResponse("Not found", { status: 404 })
  }

  const health = await getPlatformHealth(createServiceClient())

  log.info("platform health checked", {
    status: health.status,
    components: health.components.map(
      (entry) => `${entry.component}:${entry.status}`
    ),
  })

  return NextResponse.json(health, {
    status: health.status === "UNHEALTHY" ? 503 : 200,
    // Never cached: a health check that serves a stale answer is worse than no
    // health check.
    headers: { "cache-control": "no-store" },
  })
}
