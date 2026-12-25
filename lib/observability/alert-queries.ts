import { getCurrentUser } from "@/lib/auth/session"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  listPlatformAlertsFromDb,
  type PlatformAlert,
} from "./repository"
import { createLogger } from "./log"

export type { PlatformAlert } from "./repository"

const log = createLogger({ component: "observability.alert-queries" })

export async function listPlatformAlerts({
  status,
  offset = 0,
}: {
  status?: "OPEN" | "RESOLVED"
  offset?: number
}): Promise<{ alerts: PlatformAlert[]; total: number }> {
  const user = await getCurrentUser()

  if (!user) {
    return { alerts: [], total: 0 }
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => listPlatformAlertsFromDb(client, { status, offset })
    )
  } catch (error) {
    log.failure("could not read the alert ledger", error)
    return { alerts: [], total: 0 }
  }
}
