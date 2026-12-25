import {
  query,
  queryOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoStringOrNull, toNumberOrNull } from "@/lib/db/values"

import { safeErrorMessage } from "./redact"

export type HealthStatus = "HEALTHY" | "DEGRADED" | "UNHEALTHY" | "UNKNOWN"

export type ComponentHealth = {
  component: string
  status: HealthStatus
  detail: string
  observedAt: string | null
}

export type PlatformHealth = {
  status: HealthStatus
  checkedAt: string
  components: ComponentHealth[]
}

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

type HealthClient = QueryClient

type ProbeResult = Omit<ComponentHealth, "component">

type Probe = {
  component: string
  run: (client: HealthClient) => Promise<ProbeResult>
}

async function countRows(
  client: HealthClient,
  text: string,
  params: unknown[] = []
): Promise<number> {
  const row = await queryOne<{ c: unknown }>(client, text, params)

  if (!row) {
    throw new Error("the source could not be read")
  }

  return toNumberOrNull(row.c) ?? 0
}

const PROBES: Probe[] = [
  {
    component: "database",
    async run(client) {
      await query(client, "select 1 as ok")

      const row = await queryOne<{ c: unknown }>(
        client,
        "select count(*)::int as c from public.schema_migrations"
      )
      const applied = toNumberOrNull(row?.c) ?? 0

      if (applied === 0) {
        return {
          status: "UNKNOWN",
          detail: "No migrations are recorded in schema_migrations",
          observedAt: null,
        }
      }

      return {
        status: "HEALTHY",
        detail: `SELECT 1 succeeded; ${applied} migration(s) recorded`,
        observedAt: null,
      }
    },
  },
  {
    component: "outbox",
    async run(client) {
      const [pending, dead] = await Promise.all([
        countRows(
          client,
          `select count(*)::int as c
           from public.tenant_outbox_events
           where status in ('PENDING', 'PROCESSING')`
        ),
        countRows(
          client,
          `select count(*)::int as c
           from public.tenant_outbox_events
           where status = 'DEAD_LETTER'`
        ),
      ])

      return {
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
        countRows(
          client,
          `select count(*)::int as c
           from public.conversion_deliveries
           where status = 'PENDING'`
        ),
        countRows(
          client,
          `select count(*)::int as c
           from public.conversion_deliveries
           where status = 'FAILED'`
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
      const data = await queryOne<{ last_run_at: unknown }>(
        client,
        `select last_run_at
         from public.report_checkpoints
         where name = 'reporting'
         limit 1`
      )

      const lastRunAt = data ? toIsoStringOrNull(data.last_run_at) : null

      if (!lastRunAt) {
        return {
          status: "UNKNOWN",
          detail: "The reporting rollup has never run",
          observedAt: null,
        }
      }

      const ageHours = (Date.now() - Date.parse(lastRunAt)) / 3_600_000

      return {
        status: ageHours > 24 ? "DEGRADED" : "HEALTHY",
        detail: `Last rebuilt ${ageHours.toFixed(1)}h ago`,
        observedAt: lastRunAt,
      }
    },
  },
  {
    component: "subscription_enforcement",
    async run(client) {
      const value = await rpcScalar<number | string | null>(
        client,
        "count_lapsed_paid_subscriptions",
        []
      )
      const lapsed = toNumberOrNull(value) ?? 0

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
      const failed = await countRows(
        client,
        `select count(*)::int as c
         from public.tenant_databases
         where provisioning_status = 'FAILED'`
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
      const failing = await countRows(
        client,
        `select count(*)::int as c
         from public.domains
         where type = 'CUSTOM' and status = 'FAILED'`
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
