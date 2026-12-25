/**
 * Health probes — Neon/PGlite port of tests/isolation/health.ts.
 */
import {
  getPlatformHealth,
  worstStatus,
} from "../../lib/observability/health.ts"
import {
  asQueryClient,
  createChecker,
  withIsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

const EXPECTED_COMPONENTS = [
  "database",
  "outbox",
  "conversion_delivery",
  "reporting",
  "subscription_enforcement",
  "tenant_provisioning",
  "custom_domains",
]
const STATUSES = ["HEALTHY", "DEGRADED", "UNHEALTHY", "UNKNOWN"]

withIsolationDb(async (db) => {
  const checkpoint = await db.service(async (client) => {
    const result = await client.query(
      "update public.report_checkpoints set last_run_at = now() where name = 'reporting'"
    )
    return result.rowCount
  })
  if (checkpoint === 0) {
    // Seed the checkpoint if a fresh baseline has not created it.
    await db.service(async (client) => {
      await client.query(
        `insert into public.report_checkpoints (name, last_day, last_run_at, note)
         values ('reporting', current_date, now(), 'seeded')
         on conflict (name) do update set last_run_at = now()`
      )
    })
  }

  const health = await db.service((client) =>
    getPlatformHealth(asQueryClient(client))
  )
  const names = health.components.map((entry) => entry.component)

  check(
    "every component is reported exactly once",
    EXPECTED_COMPONENTS.every((name) => names.includes(name)) &&
      names.length === EXPECTED_COMPONENTS.length,
    names
  )

  check(
    "every status is one of the four",
    health.components.every((entry) => STATUSES.includes(entry.status)),
    health.components.map((entry) => `${entry.component}:${entry.status}`)
  )

  check(
    "the overall status is the worst component",
    health.status === worstStatus(health.components.map((entry) => entry.status)),
    { overall: health.status }
  )

  check(
    "every probe can read its source",
    health.components.every((entry) => entry.status !== "UNKNOWN"),
    health.components
      .filter((entry) => entry.status === "UNKNOWN")
      .map((entry) => `${entry.component}: ${entry.detail}`)
  )

  const reporting = health.components.find(
    (entry) => entry.component === "reporting"
  )
  check(
    "the reporting probe reports how fresh the projections are",
    reporting?.observedAt !== null && reporting?.observedAt !== undefined,
    reporting
  )

  finish("health")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
