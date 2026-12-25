/**
 * Container healthcheck for the VPS app.
 *
 * The internal health endpoint requires the shared maintenance secret and
 * returns 503 when the platform is UNHEALTHY. This probe sends the secret from
 * the container environment (never from a committed file) and fails on any
 * non-200 answer, so Docker marks the container unhealthy rather than healthy
 * with a dead database.
 */
const port = process.env.PORT?.trim() || "3000"
const secret = process.env.MAINTENANCE_SECRET?.trim()

if (!secret) {
  console.error("healthcheck: MAINTENANCE_SECRET is not set")
  process.exit(1)
}

const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), 4_000)

try {
  const response = await fetch(
    `http://127.0.0.1:${port}/api/v1/internal/health`,
    {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
    }
  )

  if (!response.ok) {
    const body = await response.text().catch(() => "")
    console.error(
      `healthcheck: HTTP ${response.status}${body ? ` ${body.slice(0, 200)}` : ""}`
    )
    process.exit(1)
  }

  process.exit(0)
} catch (error) {
  console.error(
    `healthcheck: ${error instanceof Error ? error.message : String(error)}`
  )
  process.exit(1)
} finally {
  clearTimeout(timer)
}
