/**
 * Alert severity, transition detection and dispatch.
 *
 * Mocked - the database client and the webhook are stubbed. What is being
 * tested is the decision: which component pages, which changes are worth
 * notifying on, and that an UNKNOWN is a ticket rather than silence.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import {
  alertableStatus,
  dispatchAlertTransitions,
  evaluateAlerts,
  severityFor,
} from "../../lib/observability/alerts.ts"
import type { PlatformHealth } from "../../lib/observability/health.ts"

const { check, finish } = createChecker()

type StubClient = Parameters<typeof evaluateAlerts>[0]

function healthOf(
  components: { component: string; status: PlatformHealth["status"] }[]
): PlatformHealth {
  return {
    status: "DEGRADED",
    checkedAt: new Date().toISOString(),
    components: components.map((entry) => ({
      component: entry.component,
      status: entry.status,
      detail: "detail",
      observedAt: null,
    })),
  }
}

function stubClient(results: Record<string, string>) {
  const calls: { name: string; args: unknown[] }[] = []

  const client: QueryClient = {
    async query(text, params = []) {
      const match = text.match(/FROM\s+([a-z_]+)\(/)
      const name = match?.[1] ?? ""
      calls.push({ name, args: params })

      const value = results[name]
      return { rows: value === undefined ? [] : [{ value }] }
    },
  }

  return { client: client as StubClient, calls }
}

async function main() {
  check("a dead-lettered outbox pages", severityFor("outbox") === "PAGE")

  check(
    "a failed tenant provisioning pages",
    severityFor("tenant_provisioning") === "PAGE"
  )

  check(
    "reporting lag is a ticket, not a page",
    severityFor("reporting") === "TICKET"
  )

  check(
    "an unknown component defaults to a ticket rather than a page",
    severityFor("something-new") === "TICKET"
  )

  check("healthy is not alertable", !alertableStatus("HEALTHY"))
  check("degraded is alertable", alertableStatus("DEGRADED"))
  check("unhealthy is alertable", alertableStatus("UNHEALTHY"))
  check("unknown is alertable", alertableStatus("UNKNOWN"))

  const opening = stubClient({
    record_platform_alert: "OPENED",
    resolve_platform_alert: "RESOLVED",
  })

  const openingTransitions = await evaluateAlerts(
    opening.client,
    healthOf([
      { component: "outbox", status: "DEGRADED" },
      { component: "reporting", status: "HEALTHY" },
    ])
  )

  check(
    "a degraded component opens an alert once",
    openingTransitions.length === 2 &&
      openingTransitions.some(
        (entry) =>
          entry.component === "outbox" &&
          entry.kind === "OPENED" &&
          entry.severity === "PAGE"
      ),
    openingTransitions
  )

  check(
    "a recovered component is resolved",
    openingTransitions.some(
      (entry) => entry.component === "reporting" && entry.kind === "RESOLVED"
    ),
    openingTransitions
  )

  const stillBroken = stubClient({
    record_platform_alert: "UPDATED",
    resolve_platform_alert: "NONE",
  })

  const stillBrokenTransitions = await evaluateAlerts(
    stillBroken.client,
    healthOf([
      { component: "outbox", status: "DEGRADED" },
      { component: "reporting", status: "HEALTHY" },
    ])
  )

  check(
    "a component that is still broken does not notify again",
    stillBrokenTransitions.length === 0,
    stillBrokenTransitions
  )

  const blind = stubClient({ record_platform_alert: "OPENED" })

  const blindTransitions = await evaluateAlerts(
    blind.client,
    healthOf([{ component: "tenant_provisioning", status: "UNKNOWN" }])
  )

  check(
    "an unreadable component opens a ticket, not a page",
    blindTransitions.length === 1 &&
      blindTransitions[0]?.severity === "TICKET" &&
      blindTransitions[0]?.detail.startsWith("UNKNOWN"),
    blindTransitions
  )

  delete process.env.ALERT_WEBHOOK_URL

  const none = await dispatchAlertTransitions([])

  check(
    "no transitions is no dispatch",
    none.dispatched === 0 && none.skipped === false,
    none
  )

  const unconfigured = await dispatchAlertTransitions([
    { component: "outbox", kind: "OPENED", severity: "PAGE", detail: "x" },
  ])

  check(
    "with no webhook configured the dispatch is skipped, not failed",
    unconfigured.dispatched === 0 && unconfigured.skipped === true,
    unconfigured
  )

  const sent: { url: string; body: string }[] = []
  const originalFetch = globalThis.fetch

  process.env.ALERT_WEBHOOK_URL = "https://hooks.example.com/alert"

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: String(init?.body) })

    return new Response("ok", { status: 200 })
  }) as typeof fetch

  const dispatched = await dispatchAlertTransitions([
    { component: "outbox", kind: "OPENED", severity: "PAGE", detail: "3 dead" },
    { component: "reporting", kind: "RESOLVED", severity: "TICKET", detail: "fresh" },
  ])

  check(
    "a configured webhook receives the batch",
    dispatched.dispatched === 2 && sent.length === 1,
    dispatched
  )

  const body = JSON.parse(sent[0]?.body ?? "{}") as {
    text?: string
    severity?: string
  }

  check(
    "the payload carries a pasteable summary and the highest severity",
    body.text?.includes("outbox") === true &&
      body.text?.includes("3 dead") === true &&
      body.severity === "PAGE",
    body
  )

  globalThis.fetch = (async () =>
    new Response("nope", { status: 500 })) as typeof fetch

  const refused = await dispatchAlertTransitions([
    { component: "outbox", kind: "OPENED", severity: "PAGE", detail: "x" },
  ])

  check(
    "a refusing webhook is reported rather than thrown",
    refused.dispatched === 0 && refused.skipped === false,
    refused
  )

  globalThis.fetch = originalFetch
  delete process.env.ALERT_WEBHOOK_URL

  finish("alerts")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
