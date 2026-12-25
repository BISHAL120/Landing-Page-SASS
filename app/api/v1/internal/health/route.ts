import { NextResponse, type NextRequest } from "next/server"

import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction } from "@/lib/db/tenant"
import { getPlatformHealth, type PlatformHealth } from "@/lib/observability/health"
import { createLogger, newRequestId } from "@/lib/observability/log"
import { isAuthorizedInternalRequest } from "@/lib/observability/secret"

export async function GET(request: NextRequest) {
  const log = createLogger({
    component: "health",
    requestId: request.headers.get("cf-ray") ?? newRequestId(),
  })

  if (!isAuthorizedInternalRequest(request)) {
    return new NextResponse("Not found", { status: 404 })
  }

  let health: PlatformHealth

  try {
    health = await withServiceTransaction((client) =>
      getPlatformHealth(client)
    )
  } catch (error) {
    const info = databaseError(error)
    log.failure("platform health could not be checked", error)

    health = {
      status: "UNKNOWN",
      checkedAt: new Date().toISOString(),
      components: [
        {
          component: "database",
          status: "UNKNOWN",
          detail: `Could not be read: ${info.message}`,
          observedAt: null,
        },
      ],
    }
  }

  log.info("platform health checked", {
    status: health.status,
    components: health.components.map(
      (entry) => `${entry.component}:${entry.status}`
    ),
  })

  return NextResponse.json(health, {
    status: health.status === "UNHEALTHY" ? 503 : 200,
    headers: { "cache-control": "no-store" },
  })
}
