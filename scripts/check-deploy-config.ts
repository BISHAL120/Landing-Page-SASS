/**
 * Deploy preflight.
 *
 * Fails loudly when the configuration would produce a Worker that silently does
 * nothing: a self-reference binding that resolves to another Worker, a queue the
 * consumer does not read, a site URL still pointing at localhost, or a secret
 * that is simply absent. Each of those produces a working-looking deployment
 * with a feature quietly missing, which is the failure mode this exists to stop.
 *
 *   pnpm check:config             # the app
 *   pnpm check:config:consumer    # the events consumer
 *
 * Runs from `.env`/`.env.local` for the secrets, and reads both wrangler files
 * for the wiring. Warnings are things with a documented fallback; errors stop a
 * deploy.
 */
import { readFileSync } from "node:fs"

import {
  CONSUMER_REQUIRED_VARS,
  checkEnv,
  checkQueueWiring,
  checkWranglerConfig,
  parseJsonc,
  type ConfigIssue,
  type WranglerConfig,
} from "../lib/deploy/config.ts"

const APP_CONFIG = "wrangler.jsonc"
const CONSUMER_CONFIG = "workers/events-consumer/wrangler.jsonc"

function read(path: string): WranglerConfig {
  try {
    return parseJsonc(readFileSync(path, "utf8")) as WranglerConfig
  } catch (error) {
    console.error(
      `Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`
    )

    process.exit(1)
  }
}

const target = process.argv.includes("--consumer") ? "consumer" : "app"

const app = read(APP_CONFIG)
const consumer = read(CONSUMER_CONFIG)

const consumerIssues: ConfigIssue[] = CONSUMER_REQUIRED_VARS.flatMap((key) => {
  const value = consumer.vars?.[key]
  if (!value?.trim()) {
    return [{ level: "error" as const, message: `workers/events-consumer/wrangler.jsonc is missing the var ${key}.` }]
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(value)) {
    return [{ level: "error" as const, message: `${key} is ${value} - the consumer must reach the deployed app.` }]
  }
  return []
})

const issues: ConfigIssue[] = [
  ...checkWranglerConfig(app),
  // Checked for both targets: the queue is one name written in two files, and a
  // mismatch only shows up as notifications that never arrive.
  ...checkQueueWiring(app, consumer),
  ...consumerIssues,
  ...checkEnv(target, process.env),
]

const warnings = issues.filter((issue) => issue.level === "warn")
const errors = issues.filter((issue) => issue.level === "error")

for (const issue of warnings) {
  console.warn(`  warn   ${issue.message}`)
}

for (const issue of errors) {
  console.error(`  error  ${issue.message}`)
}

if (errors.length > 0) {
  console.error(
    `\n${errors.length} problem(s) in the ${target} configuration. ` +
      `See DEPLOYING.md before deploying.`
  )

  process.exit(1)
}

console.log(
  `The ${target} configuration is complete` +
    (warnings.length > 0 ? ` (${warnings.length} warning(s))` : "") +
    "."
)
