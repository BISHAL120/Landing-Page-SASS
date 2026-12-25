import { closePool } from "../db/pool"
import { closeTenantPools } from "../db/tenant"

/**
 * Graceful shutdown for the VPS/Node deployment.
 *
 * Next.js already installs its own SIGTERM/SIGINT handler in `next start` and
 * the standalone server: it stops accepting connections, waits for in-flight
 * requests and `after()` callbacks, then exits. This module only releases the
 * database pools on the same signal.
 *
 * The close is delayed by a drain window rather than run immediately: closing
 * the pool the instant a signal arrives would make a request that has not yet
 * checked out a client fail during the drain Next.js is still waiting on.
 * If Next exits before the window elapses the process teardown closes the
 * sockets; if it is still draining the timer releases the pools first.
 */
const DEFAULT_DRAIN_MS = 10_000

let registered = false

function drainMs(): number {
  const raw = Number(process.env.SHUTDOWN_DRAIN_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_DRAIN_MS
}

export function registerShutdownHandlers(): void {
  if (registered || typeof process.on !== "function") {
    return
  }

  registered = true
  let closing = false

  const onSignal = (): void => {
    if (closing) {
      return
    }

    closing = true

    const timer = setTimeout(() => {
      void closeTenantPools()
        .catch(() => {})
        .finally(() => {
          void closePool().catch(() => {})
        })
    }, drainMs())

    // Do not keep the process alive just for the cleanup timer; Next owns the
    // exit decision.
    timer.unref?.()
  }

  process.once("SIGTERM", onSignal)
  process.once("SIGINT", onSignal)
}
