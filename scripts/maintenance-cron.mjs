/**
 * Maintenance sweep loop for the VPS deployment.
 *
 * Calls the secret-gated maintenance endpoint on an interval: subscription
 * expiry, renewal invoices, abandoned-order cleanup, outbox delivery, conversion
 * delivery, reporting rollup, retention pruning and domain provisioning. The
 * payment webhook also dispatches inline; this is the backstop.
 *
 * The URL defaults to the compose service name so the loop talks to the app
 * over the private network and never depends on public DNS or TLS.
 */
const secret = process.env.MAINTENANCE_SECRET?.trim()

if (!secret) {
  console.error(
    JSON.stringify({
      level: "error",
      time: new Date().toISOString(),
      component: "maintenance-cron",
      message: "MAINTENANCE_SECRET is not set; refusing to start",
    })
  )
  process.exit(1)
}

const target = (
  process.env.MAINTENANCE_TARGET_URL?.trim() || "http://app:3000"
).replace(/\/+$/, "")
const intervalSeconds = (() => {
  const parsed = Number(process.env.MAINTENANCE_INTERVAL_SECONDS)
  return Number.isFinite(parsed) && parsed >= 10 ? parsed : 300
})()

let stopped = false
let wake = null

function log(level, message, fields = {}) {
  const line = {
    level,
    time: new Date().toISOString(),
    component: "maintenance-cron",
    message,
    ...fields,
  }
  if (level === "error") console.error(JSON.stringify(line))
  else console.log(JSON.stringify(line))
}

function sleep(ms) {
  return new Promise((resolve) => {
    wake = resolve
    setTimeout(resolve, ms)
  })
}

async function sweep() {
  const startedAt = Date.now()
  try {
    const response = await fetch(`${target}/api/v1/internal/maintenance`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(60_000),
    })

    log(response.ok ? "info" : "error", "maintenance sweep finished", {
      status: response.status,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    log("error", "maintenance sweep failed", {
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    })
  }
}

async function shutdown(signal) {
  if (stopped) return
  stopped = true
  log("info", "stopping maintenance loop", { signal })
  wake?.()
  process.exit(0)
}

process.once("SIGTERM", () => void shutdown("SIGTERM"))
process.once("SIGINT", () => void shutdown("SIGINT"))

log("info", "maintenance loop started", {
  intervalSeconds,
  target: target.replace(/\/+$/, ""),
})

while (!stopped) {
  await sweep()
  if (stopped) break
  await sleep(intervalSeconds * 1000)
}
