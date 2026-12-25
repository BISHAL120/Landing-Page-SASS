/**
 * The health probes, against the real schema.
 *
 * The valuable assertion here is that every probe can *read*: a wrong column
 * name or a table that moved would make the probe report UNKNOWN, which is a
 * silent failure in production - the health check would look present and mean
 * nothing. Running it against the deployed schema is what catches that.
 *
 *   pnpm legacy:health
 */
import { createClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { getPlatformHealth, worstStatus } from "../../lib/observability/health.ts"

const config = loadTestConfig()
const { url, serviceRoleKey } = config
const { check, finish } = createChecker()

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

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

async function main() {
  console.log(`Health test (${config.target})\n`)

  // The reporting probe reports UNKNOWN until the rollup has run once, which is
  // correct behaviour but not what this suite is testing - so the checkpoint is
  // given a recent run first.
  const { error: checkpointError } = await admin
    .from("report_checkpoints")
    .update({ last_run_at: new Date().toISOString() })
    .eq("name", "reporting")

  if (checkpointError) {
    throw new Error(`could not prime the reporting checkpoint: ${checkpointError.message}`)
  }

  const health = await getPlatformHealth(
    admin as unknown as Parameters<typeof getPlatformHealth>[0]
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

  // The regression this suite exists for: a probe that cannot read its source
  // reports UNKNOWN, so a broken query is visible rather than hidden.
  check(
    "every probe can read its source",
    health.components.every((entry) => entry.status !== "UNKNOWN"),
    health.components
      .filter((entry) => entry.status === "UNKNOWN")
      .map((entry) => `${entry.component}: ${entry.detail}`)
  )

  check(
    "the reporting probe reports how fresh the projections are",
    health.components.find((entry) => entry.component === "reporting")?.observedAt !== null,
    health.components.find((entry) => entry.component === "reporting")
  )

  console.log()
  finish("health")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
