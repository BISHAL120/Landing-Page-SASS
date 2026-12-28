import { Pool } from "pg"

import { safeErrorMessage } from "../observability/redact"

/**
 * Postgres connection pool for Neon. Server-only.
 *
 * The app runs as a long-lived Node.js process on the VPS, so the driver is the
 * plain TCP `pg` client pointed at Neon's pooled connection string
 * (`DATABASE_URL`). `@neondatabase/serverless` exists for edge runtimes and
 * Cloudflare Workers, where TCP sockets are unavailable; neither applies here,
 * and its WebSocket/HTTP transports add latency and failure modes a TCP pool
 * does not have.
 *
 * The pool is lazy, and importing this module must never read or validate the
 * environment: `next build` loads route modules without a database secret, and
 * a module-load throw would break a build that never queries the database. The
 * first `getPool()` call is the boundary that requires `DATABASE_URL`.
 */
const POOL_MAX = 10
const IDLE_TIMEOUT_MS = 30_000
const CONNECTION_TIMEOUT_MS = 10_000
const STATEMENT_TIMEOUT_MS = 15_000
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000

let pool: Pool | null = null

function requireDatabaseUrl(): string {
  const connectionString = process.env.DATABASE_URL?.trim()

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. The Neon pooled connection string is required " +
        "at runtime - see .env.example."
    )
  }

  return connectionString
}

function logPoolError(connectionString: string, error: unknown): void {
  // Idle clients can fail in the background. Redact the message twice: once for
  // credential-shaped text, and once by removing this deployment's own
  // connection string if a driver error ever echoes it verbatim.
  const message = safeErrorMessage(error).replaceAll(
    connectionString,
    "[DATABASE_URL]"
  )

  console.error(
    JSON.stringify({ level: "error", component: "db.pool", message })
  )
}

/**
 * The process-wide pool.
 *
 * Ten connections suits a single VPS instance: it bounds concurrency for one
 * Node.js process while Neon's pooled endpoint multiplexes those connections
 * onto far fewer Postgres backends. Without a ceiling, a burst of slow queries
 * could open a connection per request and exhaust the database's connection
 * limit instead of queueing in the pool.
 */
export function getPool(): Pool {
  if (pool) {
    return pool
  }

  const connectionString = requireDatabaseUrl()

  const created = new Pool({
    connectionString,
    max: POOL_MAX,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    application_name: "bikry",
  })

  created.on("error", (error) => {
    logPoolError(connectionString, error)
  })

  pool = created
  return created
}

/** Ends the pool and clears the singleton. Safe when no pool exists yet. */
export async function closePool(): Promise<void> {
  const current = pool
  pool = null

  if (current) {
    await current.end()
  }
}
