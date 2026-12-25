import { rpcScalar, type QueryClient } from "@/lib/db/query"

import type { HealthStatus, PlatformHealth } from "./health"
import { createLogger } from "./log"

export type AlertSeverity = "PAGE" | "TICKET"

const SEVERITY: Record<string, AlertSeverity> = {
  outbox: "PAGE",
  tenant_provisioning: "PAGE",
  conversion_delivery: "TICKET",
  reporting: "TICKET",
  subscription_enforcement: "TICKET",
  custom_domains: "TICKET",
  database: "TICKET",
}

export function severityFor(component: string): AlertSeverity {
  return SEVERITY[component] ?? "TICKET"
}

export function alertableStatus(status: HealthStatus): boolean {
  return status !== "HEALTHY"
}

export type AlertTransition = {
  component: string
  kind: "OPENED" | "RESOLVED"
  severity: AlertSeverity
  detail: string
}

type AlertClient = QueryClient

const log = createLogger({ component: "observability.alerts" })

export async function evaluateAlerts(
  client: AlertClient,
  health: PlatformHealth
): Promise<AlertTransition[]> {
  const transitions: AlertTransition[] = []

  for (const entry of health.components) {
    const component = entry.component

    if (!alertableStatus(entry.status)) {
      let data: string | null

      try {
        data = await rpcScalar<string>(client, "resolve_platform_alert", [
          component,
        ])
      } catch (error) {
        log.failure("could not resolve an alert", error, { component })
        continue
      }

      if (data === "RESOLVED") {
        transitions.push({
          component,
          kind: "RESOLVED",
          severity: severityFor(component),
          detail: entry.detail,
        })
      }

      continue
    }

    const severity: AlertSeverity =
      entry.status === "UNKNOWN" ? "TICKET" : severityFor(component)

    const detail = `${entry.status}: ${entry.detail}`

    let data: string | null

    try {
      data = await rpcScalar<string>(client, "record_platform_alert", [
        component,
        severity,
        detail,
      ])
    } catch (error) {
      log.failure("could not record an alert", error, { component })
      continue
    }

    if (data === "OPENED") {
      transitions.push({ component, kind: "OPENED", severity, detail })
    }
  }

  return transitions
}

export type DispatchResult = {
  dispatched: number
  skipped: boolean
}

export async function dispatchAlertTransitions(
  transitions: AlertTransition[]
): Promise<DispatchResult> {
  if (transitions.length === 0) {
    return { dispatched: 0, skipped: false }
  }

  const url = process.env.ALERT_WEBHOOK_URL?.trim()

  if (!url) {
    return { dispatched: 0, skipped: true }
  }

  const pages = transitions.filter((entry) => entry.severity === "PAGE").length

  const text = transitions
    .map(
      (entry) =>
        `${entry.kind === "OPENED" ? "OPENED" : "RESOLVED"} ${entry.component} ` +
        `[${entry.severity}] — ${entry.detail}`
    )
    .join("\n")

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
        severity: pages > 0 ? "PAGE" : "TICKET",
        transitions,
      }),
      signal: AbortSignal.timeout(10_000),
    })

    if (!response.ok) {
      log.failure("alert webhook refused the batch", new Error(`HTTP ${response.status}`))
      return { dispatched: 0, skipped: false }
    }

    return { dispatched: transitions.length, skipped: false }
  } catch (error) {
    log.failure("alert webhook could not be reached", error)
    return { dispatched: 0, skipped: false }
  }
}
