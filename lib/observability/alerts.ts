import type { SupabaseClient } from "@supabase/supabase-js"

import type { Database } from "../supabase/types"
import type { HealthStatus, PlatformHealth } from "./health"
import { createLogger } from "./log"

/**
 * Turning health into alerts (requirement 28, plan §3).
 *
 * The health check answers "what is the state now"; this decides what is worth
 * telling somebody about. Two rules keep it from becoming noise:
 *
 * - an alert is opened only on a *transition*, so a component that stays broken
 *   notifies once rather than on every sweep;
 * - severity follows the plan's split, so what breaks selling or isolation pages
 *   while what degrades reporting or one store's tracking only opens a ticket.
 *
 * A component that cannot be read is a ticket of its own: a blind spot is not a
 * healthy component, and silently dropping it is the failure this exists to
 * avoid.
 */

export type AlertSeverity = "PAGE" | "TICKET"

/**
 * Which components page.
 *
 * Everything else opens a ticket. The list is short on purpose: a page is a
 * claim that somebody should stop what they are doing.
 */
const SEVERITY: Record<string, AlertSeverity> = {
  // A dead letter is a notification or a conversion that will never arrive.
  outbox: "PAGE",
  // A tenant on the wrong storage is a cutover that failed.
  tenant_provisioning: "PAGE",
  conversion_delivery: "TICKET",
  reporting: "TICKET",
  subscription_enforcement: "TICKET",
  custom_domains: "TICKET",
}

export function severityFor(component: string): AlertSeverity {
  return SEVERITY[component] ?? "TICKET"
}

/** Anything that is not healthy is worth recording; UNKNOWN included. */
export function alertableStatus(status: HealthStatus): boolean {
  return status !== "HEALTHY"
}

export type AlertTransition = {
  component: string
  kind: "OPENED" | "RESOLVED"
  severity: AlertSeverity
  detail: string
}

type AlertClient = SupabaseClient<Database>

const log = createLogger({ component: "observability.alerts" })

/**
 * Reconciles the alert ledger with the current health.
 *
 * Returns only the transitions, so the caller can notify on those and nothing
 * else. A failed write is logged and skipped rather than thrown: one alert that
 * could not be recorded must not fail the sweep that also delivers notifications
 * and invoices.
 */
export async function evaluateAlerts(
  client: AlertClient,
  health: PlatformHealth
): Promise<AlertTransition[]> {
  const transitions: AlertTransition[] = []

  for (const entry of health.components) {
    const component = entry.component

    if (!alertableStatus(entry.status)) {
      const { data, error } = await client.rpc("resolve_platform_alert", {
        p_component: component,
      })

      if (error) {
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

    // UNKNOWN is a monitoring blind spot, which is a ticket regardless of how
    // badly the component would page if it were readable.
    const severity: AlertSeverity =
      entry.status === "UNKNOWN" ? "TICKET" : severityFor(component)

    const detail = `${entry.status}: ${entry.detail}`

    const { data, error } = await client.rpc("record_platform_alert", {
      p_component: component,
      p_severity: severity,
      p_detail: detail,
    })

    if (error) {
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
  /** Transitions sent to the webhook. */
  dispatched: number
  /** True when no webhook is configured, which is the normal state. */
  skipped: boolean
}

/**
 * Sends the transitions to the configured webhook.
 *
 * A webhook rather than a provider SDK: it is the one shape Slack, PagerDuty and
 * a plain collector all accept, and it keeps the platform free of a vendor. With
 * nothing configured this is a no-op - the ledger and the operator's alert page
 * are still the record, so an unconfigured deployment is quieter, not blind.
 *
 * Never throws: an alerting outage must not fail the sweep that does the work.
 */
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
      // `text` is the one field a chat webhook renders; the structured list is
      // there for anything that wants more.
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

