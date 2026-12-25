import { Pool } from "pg"

import { decryptTenantConnectionString } from "./connection-crypto"

/**
 * Tenant database routing.
 *
 * Control-plane queries always use the shared handler pool (getPool()).
 * Business-data queries go through resolveTenantPool(workspaceId), which reads
 * the tenant registry and returns either the shared pool or a cached pool for
 * the workspace's dedicated Neon database.
 *
 * The registry row is authoritative:
 *   - SHARED (any status)  -> shared pool. A failed upgrade or a retained-after-
 *                             downgrade tenant keeps the shared routing it had.
 *   - DEDICATED active/
 *     migrating/failed     -> dedicated pool (failure leaves routing unchanged;
 *                             'migrating' is the downgrade copy window).
 *   - DEDICATED retained   -> dedicated pool opened read-only for the retention
 *                             grace window; after retained_until normal routing
 *                             is denied until an operator acts.
 *   - DEDICATED provisioning or missing connection -> denied (never silently
 *                             fall back to shared, which would read stale data).
 *   - no registry row      -> shared (new/unprovisioned workspaces).
 *
 * Pools are cached with a bounded size and idle eviction. Connection strings
 * are decrypted into memory only and never stored in the cache entry or logged.
 */

export type TenantStatus =
  | "provisioning"
  | "active"
  | "migrating"
  | "retained"
  | "failed"

export type TenantStorageMode = "SHARED" | "DEDICATED"

export type TenantRegistryRouteRow = {
  workspace_id: string
  storage_mode: TenantStorageMode
  status: TenantStatus
  connection_string_encrypted: string | null
  neon_project_id: string | null
  retained_until: string | Date | null
}

export type TenantRoute =
  | { kind: "shared" }
  | {
      kind: "dedicated"
      workspaceId: string
      connectionStringEncrypted: string
      readOnly: boolean
    }
  | {
      kind: "deny"
      code: string
      message: string
    }

export class TenantRoutingError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "TenantRoutingError"
    this.code = code
  }
}

export function routeTenant(
  workspaceId: string,
  row: TenantRegistryRouteRow | null,
  now: Date = new Date()
): TenantRoute {
  if (!workspaceId) {
    return { kind: "shared" }
  }

  if (!row) {
    return { kind: "shared" }
  }

  if (row.workspace_id !== workspaceId) {
    return {
      kind: "deny",
      code: "tenant_registry_mismatch",
      message: "Tenant registry row does not belong to this workspace.",
    }
  }

  if (row.storage_mode === "SHARED") {
    return { kind: "shared" }
  }

  if (!row.neon_project_id || !row.connection_string_encrypted) {
    return {
      kind: "deny",
      code: "tenant_dedicated_missing_connection",
      message: "Dedicated tenant database is not fully provisioned.",
    }
  }

  if (row.status === "retained") {
    if (row.retained_until !== null) {
      const until = new Date(row.retained_until).getTime()
      if (Number.isFinite(until) && until <= now.getTime()) {
        return {
          kind: "deny",
          code: "tenant_retained_expired",
          message:
            "The tenant retention grace period has ended. Operator action is required.",
        }
      }
    }

    return {
      kind: "dedicated",
      workspaceId,
      connectionStringEncrypted: row.connection_string_encrypted,
      readOnly: true,
    }
  }

  if (
    row.status === "active" ||
    row.status === "migrating" ||
    row.status === "failed"
  ) {
    return {
      kind: "dedicated",
      workspaceId,
      connectionStringEncrypted: row.connection_string_encrypted,
      readOnly: false,
    }
  }

  return {
    kind: "deny",
    code: "tenant_status_unroutable",
    message: `Tenant database status '${row.status}' cannot serve traffic.`,
  }
}

const DEFAULT_MAX_POOLS = 20
const DEFAULT_IDLE_MS = 5 * 60 * 1000
const TENANT_POOL_MAX = 5
const TENANT_IDLE_TIMEOUT_MS = 30_000
const TENANT_CONNECTION_TIMEOUT_MS = 10_000
const TENANT_STATEMENT_TIMEOUT_MS = 15_000

export type TenantPoolFactory = (
  connectionString: string,
  options: { readOnly: boolean }
) => Pool

export function createPgTenantPool(
  connectionString: string,
  options: { readOnly: boolean }
): Pool {
  return new Pool({
    connectionString,
    max: TENANT_POOL_MAX,
    idleTimeoutMillis: TENANT_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: TENANT_CONNECTION_TIMEOUT_MS,
    statement_timeout: TENANT_STATEMENT_TIMEOUT_MS,
    application_name: "bikry-tenant",
    ...(options.readOnly
      ? { options: "-c default_transaction_read_only=on" }
      : {}),
  })
}

export type TenantRouterOptions = {
  getSharedPool: () => Pool
  loadRegistry: (workspaceId: string) => Promise<TenantRegistryRouteRow | null>
  createDedicatedPool?: TenantPoolFactory
  decrypt?: (encrypted: string, workspaceId: string) => string
  maxPools?: number
  idleMs?: number
  now?: () => Date
}

type CachedPool = {
  pool: Pool
  readOnly: boolean
  lastUsedAt: number
}

export type TenantRouter = {
  resolve(workspaceId?: string | null): Promise<Pool>
  cacheSize(): number
  closeAll(): Promise<void>
}

export function createTenantRouter(options: TenantRouterOptions): TenantRouter {
  const maxPools = options.maxPools ?? DEFAULT_MAX_POOLS
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS
  const factory = options.createDedicatedPool ?? createPgTenantPool
  const decrypt = options.decrypt ?? decryptTenantConnectionString
  const now = options.now ?? (() => new Date())
  const cache = new Map<string, CachedPool>()

  function evict(workspaceId: string): void {
    const entry = cache.get(workspaceId)
    if (!entry) return
    cache.delete(workspaceId)
    void entry.pool.end().catch(() => {})
  }

  function sweepIdleAndBound(): void {
    const current = now().getTime()
    for (const [workspaceId, entry] of cache) {
      if (current - entry.lastUsedAt > idleMs) {
        evict(workspaceId)
      }
    }

    while (cache.size > maxPools) {
      let oldestKey: string | null = null
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [workspaceId, entry] of cache) {
        if (entry.lastUsedAt < oldestAt) {
          oldestAt = entry.lastUsedAt
          oldestKey = workspaceId
        }
      }
      if (oldestKey === null) break
      evict(oldestKey)
    }
  }

  async function resolve(workspaceId?: string | null): Promise<Pool> {
    if (!workspaceId) {
      return options.getSharedPool()
    }

    sweepIdleAndBound()

    let row: TenantRegistryRouteRow | null
    try {
      row = await options.loadRegistry(workspaceId)
    } catch {
      throw new TenantRoutingError(
        "tenant_registry_unavailable",
        "Could not resolve the tenant database route."
      )
    }

    const route = routeTenant(workspaceId, row, now())

    if (route.kind === "shared") {
      return options.getSharedPool()
    }

    if (route.kind === "deny") {
      throw new TenantRoutingError(route.code, route.message)
    }

    const workspaceKey = route.workspaceId
    const existing = cache.get(workspaceKey)
    if (existing && existing.readOnly === route.readOnly) {
      existing.lastUsedAt = now().getTime()
      return existing.pool
    }

    if (existing) {
      evict(workspaceKey)
    }

    let connectionString: string
    try {
      connectionString = decrypt(
        route.connectionStringEncrypted,
        route.workspaceId
      )
    } catch {
      throw new TenantRoutingError(
        "tenant_credentials_invalid",
        "Tenant database credentials could not be decrypted."
      )
    }

    const pool = factory(connectionString, { readOnly: route.readOnly })
    cache.set(workspaceKey, {
      pool,
      readOnly: route.readOnly,
      lastUsedAt: now().getTime(),
    })
    sweepIdleAndBound()
    return pool
  }

  return {
    resolve,
    cacheSize: () => cache.size,
    async closeAll() {
      const entries = [...cache.values()]
      cache.clear()
      await Promise.all(entries.map((entry) => entry.pool.end().catch(() => {})))
    },
  }
}
