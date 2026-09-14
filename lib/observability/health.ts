import type { SupabaseClient } from "@supabase/supabase-js"

import type { Database } from "../supabase/types"
import { safeErrorMessage } from "./redact"

/**
 * The platform's operational health (requirement 28).
 *
 * A read model over the tables the asynchronous work already lives in, rather
 * than a separate metrics store: the outbox is the queue, `conversion_deliveries`
 * is the ad pipeline, and a checkpoint is how fresh reporting is. That keeps one
 * source of truth per component and means nothing here can report "fine" while
 * the thing it describes is stuck.
 *
 * The rule that matters: **missing telemetry is UNKNOWN, not HEALTHY.** A probe
 * that cannot be read is reported as unknown, and an unknown anywhere keeps the
 * overall status out of HEALTHY - so a broken monitoring query can never look
 * like a healthy platform.
 */

export type HealthStatus = "HEALTHY" | "DEGRADED" | "UNHEALTHY" | "UNKNOWN"

export type ComponentHealth = {
  component: string
  status: HealthStatus
  detail: string
  /** When the underlying signal was observed, when it carries a time. */
  observedAt: string | null
}

export type PlatformHealth = {
  status: HealthStatus
  checkedAt: string
  components: ComponentHealth[]
}

/**
 * Ordering for the overall status.
 *
 * UNKNOWN sits above HEALTHY on purpose: a component that cannot be observed
 * must not be indistinguishable from one that is healthy, or the whole check is
 * a green light that means nothing.
 */
const SEVERITY: Record<HealthStatus, number> = {
  HEALTHY: 0,
  UNKNOWN: 1,
  DEGRADED: 2,
  UNHEALTHY: 3,
}

export function worstStatus(statuses: HealthStatus[]): HealthStatus {
  if (statuses.length === 0) {
    return "UNKNOWN"
  }

  return statuses.reduce((worst, status) =>
    SEVERITY[status] > SEVERITY[worst] ? status : worst
  )
}

type HealthClient = SupabaseClient<Database>

type ProbeResult = Omit<ComponentHealth, "component">

type Probe = {
  component: string
  run: (client: HealthClient) => Promise<ProbeResult>
}

/** Counts rows, throwing on a read failure so the probe reports UNKNOWN. */
async function countOf(
  query: PromiseLike<{ count: number | null; error: { message: string } | null }>
): Promise<number> {
  const { count, error } = await query

  if (error) {
    // A `head` request can come back with an empty message, so fall back to
    // something that at least says a read failed rather than an empty detail.
    throw new Error(error.message || "the source could not be read")
  }

  return count ?? 0
}

const PROBES: Probe[] = [
  {
    component: "outbox",
    async run(client) {
      const [pending, dead] = await Promise.all([
        // PROCESSING counts as queued: a row a dead consumer left leased is
        // still work that has not been delivered, and reporting only PENDING made
        // a stuck outbox look healthy.
        countOf(
          client
            .from("tenant_outbox_events")
            .select("id", { count: "exact", head: true })
            .in("status", ["PENDING", "PROCESSING"])
        ),
        countOf(
          client
            .from("tenant_outbox_events")
            .select("id", { count: "exact", head: true })
            .eq("status", "DEAD_LETTER")
        ),
      ])

      return {
        // A dead letter is a notification somebody never received.
        status: dead > 0 ? "DEGRADED" : "HEALTHY",
        detail: `${pending} queued, ${dead} dead-lettered`,
        observedAt: null,
      }
    },
  },
  {
    component: "conversion_delivery",
    async run(client) {
      const [pending, failed] = await Promise.all([
        countOf(
          client
            .from("conversion_deliveries")
            .select("id", { count: "exact", head: true })
            .eq("status", "PENDING")
        ),
        countOf(
          client
            .from("conversion_deliveries")
            .select("id", { count: "exact", head: true })
            .eq("status", "FAILED")
        ),
      ])

      return {
        status: failed > 0 ? "DEGRADED" : "HEALTHY",
        detail: `${pending} queued, ${failed} dead-lettered`,
        observedAt: null,
      }
    },
  },
  {
    component: "reporting",
    async run(client) {
      const { data, error } = await client
        .from("report_checkpoints")
        .select("last_run_at")
        .eq("name", "reporting")
        .maybeSingle()

      if (error) {
        throw new Error(error.message)
      }

      if (!data?.last_run_at) {
        return {
          status: "UNKNOWN",
          detail: "The reporting rollup has never run",
          observedAt: null,
        }
      }

      const ageHours = (Date.now() - Date.parse(data.last_run_at)) / 3_600_000

      return {
        status: ageHours > 24 ? "DEGRADED" : "HEALTHY",
        detail: `Last rebuilt ${ageHours.toFixed(1)}h ago`,
        observedAt: data.last_run_at,
      }
    },
  },
  {
    component: "subscription_enforcement",
    async run(client) {
      // Counted in the database, because the predicate is `workspace_plan_is_paid`
      // and PostgREST cannot filter on a function. A free subscription past its
      // period end is not a lapse - it is a plan that is never renewed - so
      // counting it made a working platform report DEGRADED forever. The grace
      // is the function's default: a day past the period end is generous for the
      // sweep, so anything older is enforcement that has stopped, not timing.
      const { data, error } = await client.rpc("count_lapsed_paid_subscriptions")

      if (error) {
        throw new Error(error.message)
      }

      const lapsed = data ?? 0

      return {
        status: lapsed > 0 ? "DEGRADED" : "HEALTHY",
        detail: `${lapsed} paid subscriptions lapsed more than a day ago`,
        observedAt: null,
      }
    },
  },
  {
    component: "tenant_provisioning",
    async run(client) {
      // `tenant_databases` is keyed by `workspace_id`, not `id` - one database
      // record per workspace.
      const failed = await countOf(
        client
          .from("tenant_databases")
          .select("workspace_id", { count: "exact", head: true })
          .eq("provisioning_status", "FAILED")
      )

      return {
        status: failed > 0 ? "UNHEALTHY" : "HEALTHY",
        detail: `${failed} failed`,
        observedAt: null,
      }
    },
  },
  {
    component: "custom_domains",
    async run(client) {
      const failing = await countOf(
        client
          .from("domains")
          .select("id", { count: "exact", head: true })
          .eq("type", "CUSTOM")
          .eq("status", "FAILED")
      )

      return {
        status: failing > 0 ? "DEGRADED" : "HEALTHY",
        detail: `${failing} failing verification`,
        observedAt: null,
      }
    },
  },
]

export async function getPlatformHealth(client: HealthClient): Promise<PlatformHealth> {
  const components = await Promise.all(
    PROBES.map(async (probe): Promise<ComponentHealth> => {
      try {
        const result = await probe.run(client)

        return { component: probe.component, ...result }
      } catch (error) {
        // The whole point: a probe that cannot be read is UNKNOWN, never a
        // silent HEALTHY.
        return {
          component: probe.component,
          status: "UNKNOWN",
          detail: `Could not be read: ${safeErrorMessage(error)}`,
          observedAt: null,
        }
      }
    })
  )

  return {
    status: worstStatus(components.map((entry) => entry.status)),
    checkedAt: new Date().toISOString(),
    components,
  }
}
