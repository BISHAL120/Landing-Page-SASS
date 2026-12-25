/**
 * Log redaction, the correlation line, and the health aggregation.
 *
 * Pure - no database, no network. These are the decisions that are invisible
 * until they matter: a token that reaches a log, or a health check that reports
 * a component it could not read as healthy.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { getPlatformHealth, worstStatus } from "../../lib/observability/health.ts"
import { createLogger } from "../../lib/observability/log.ts"
import { REDACTED, redact, safeErrorMessage } from "../../lib/observability/redact.ts"
import { constantTimeEquals } from "../../lib/observability/secret.ts"

const { check, finish } = createChecker()

async function main() {
  // --- Redaction -----------------------------------------------------------

  const redacted = redact({
    name: "Order",
    token: "EAAG-secret",
    nested: { password: "hunter2", ok: 1 },
    list: [{ apiKey: "k" }, "fine"],
  }) as Record<string, unknown>

  check("a sensitive key is replaced", redacted.token === REDACTED, redacted.token)

  check(
    "a sensitive key nested in an object is replaced",
    (redacted.nested as Record<string, unknown>).password === REDACTED &&
      (redacted.nested as Record<string, unknown>).ok === 1,
    redacted.nested
  )

  check(
    "a sensitive key inside an array element is replaced",
    ((redacted.list as unknown[])[0] as Record<string, unknown>).apiKey === REDACTED &&
      (redacted.list as unknown[])[1] === "fine",
    redacted.list
  )

  check(
    "an outbox payload is redacted wholesale",
    (redact({ payload: { customerEmail: "a@b.com" } }) as { payload: unknown })
      .payload === REDACTED
  )

  check(
    "a long string is truncated rather than logged whole",
    String(redact("a".repeat(600))).length <= 501
  )

  check("redaction is not confused by a plain value", redact(42) === 42)

  // A depth ceiling keeps a cyclic-looking structure from producing a huge line.
  let deep: unknown = "leaf"

  for (let index = 0; index < 10; index += 1) {
    deep = { next: deep }
  }

  check(
    "an excessively deep structure is truncated",
    JSON.stringify(redact(deep)).includes("[truncated]"),
    JSON.stringify(redact(deep)).slice(0, 80)
  )

  // --- Error messages ------------------------------------------------------

  check(
    "an error's message is extracted",
    safeErrorMessage(new Error("boom")) === "boom"
  )

  check(
    "a long error message is bounded",
    safeErrorMessage(new Error("x".repeat(600))).length <= 501
  )

  check(
    "a non-error is still readable",
    safeErrorMessage("plain failure") === "plain failure"
  )

  // --- The correlation line ------------------------------------------------

  const lines: string[] = []
  const originalLog = console.log

  console.log = (line?: unknown) => {
    lines.push(String(line))
  }

  createLogger({ component: "conversions.delivery", requestId: "req-1" }).info(
    "delivered",
    { workspaceId: "ws-1", token: "secret", attempt: 2 }
  )

  console.log = originalLog

  const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>

  check(
    "a log line carries the level, the component and the correlation ids",
    parsed.level === "info" &&
      parsed.component === "conversions.delivery" &&
      parsed.requestId === "req-1" &&
      parsed.message === "delivered",
    parsed
  )

  check(
    "a log line's fields are redacted on the way out",
    parsed.token === REDACTED && parsed.attempt === 2 && parsed.workspaceId === "ws-1",
    parsed
  )

  check(
    "a log line is a single JSON object",
    lines.length === 1 && lines[0]?.startsWith("{") === true
  )

  // --- Health aggregation --------------------------------------------------

  check("no components is unknown, not healthy", worstStatus([]) === "UNKNOWN")

  check(
    "a component that cannot be read keeps the platform out of healthy",
    worstStatus(["HEALTHY", "UNKNOWN"]) === "UNKNOWN"
  )

  check(
    "the worst component decides",
    worstStatus(["HEALTHY", "DEGRADED", "UNHEALTHY"]) === "UNHEALTHY" &&
      worstStatus(["HEALTHY", "DEGRADED"]) === "DEGRADED"
  )

  check("all healthy is healthy", worstStatus(["HEALTHY", "HEALTHY"]) === "HEALTHY")

  // A probe that throws must be reported unknown rather than omitted.
  const broken = {
    async query() {
      throw new Error("database unavailable")
    },
  } as unknown as Parameters<typeof getPlatformHealth>[0]

  const brokenHealth = await getPlatformHealth(broken)

  check(
    "a probe that throws is reported UNKNOWN, not missing",
    brokenHealth.status === "UNKNOWN" &&
      brokenHealth.components.length > 0 &&
      brokenHealth.components.every((entry) => entry.status === "UNKNOWN") &&
      brokenHealth.components[0]?.detail.includes("database unavailable") === true,
    brokenHealth
  )

  // --- The internal secret -------------------------------------------------

  check("an identical secret is accepted", constantTimeEquals("s3cret", "s3cret"))

  check(
    "a same-length wrong secret is refused",
    !constantTimeEquals("s3cret", "s3crat")
  )

  check(
    "a shorter secret is refused",
    !constantTimeEquals("s3cret", "s3cre")
  )

  check("two empty strings are equal", constantTimeEquals("", ""))

  check(
    "a non-empty secret is not equal to an empty one",
    !constantTimeEquals("s3cret", "")
  )

  finish("observability")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
