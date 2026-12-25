import type { Pool, PoolClient } from "pg"

import { decryptTenantConnectionString } from "../tenancy/connection-crypto"
import {
  createTenantRouter,
  type TenantRegistryRouteRow,
  type TenantRouter,
} from "../tenancy/routing"

import { getPool } from "./pool"
import { queryOne, type QueryClient } from "./query"

export type TenantActor = "user" | "service" | "public"

export type TenantContext = {
  userId?: string
  workspaceId?: string
  actor?: TenantActor
}

type Claim = { name: string; value: string }

function claimsFor(context: TenantContext): Claim[] {
  // A missing actor still has to be explicit for policies that branch on who is
  // calling: a user context is a user, and an unscoped one is public.
  const actor = context.actor ?? (context.userId ? "user" : "public")
  const claims: Claim[] = []

  if (context.userId !== undefined) {
    claims.push({ name: "app.user_id", value: context.userId })
  }

  if (context.workspaceId !== undefined) {
    claims.push({ name: "app.workspace_id", value: context.workspaceId })
  }

  claims.push({ name: "app.actor", value: actor })
  return claims
}

/**
 * Runs `fn` inside a transaction with the caller's claims applied.
 *
 * Claims travel through `set_config(name, value, true)`, the parameterised form
 * of `SET LOCAL`: `SET` cannot take bind parameters, so building it by string
 * interpolation would turn every id into a SQL injection surface.
 *
 * `SET LOCAL` (the third `true` argument) is what makes this safe on Neon's
 * pooled connection string. The pooler runs in transaction mode, so a plain
 * `SET` would outlive the transaction and stay attached to whichever client
 * picks up the server connection next - one workspace's identity leaking into
 * another's queries. A local setting is discarded at COMMIT or ROLLBACK, so it
 * cannot cross a pooled transaction boundary.
 */
export async function transactionWithContext<T, C extends QueryClient>(
  client: C,
  context: TenantContext,
  fn: (client: C) => Promise<T>
): Promise<T> {
  await client.query("BEGIN")

  try {
    for (const claim of claimsFor(context)) {
      await client.query("select set_config($1, $2, true)", [
        claim.name,
        claim.value,
      ])
    }

    const result = await fn(client)
    await client.query("COMMIT")
    return result
  } catch (error) {
    try {
      await client.query("ROLLBACK")
    } catch {
      // Preserve the original failure; a rollback error on a dead connection is
      // less useful than the error that got us here.
    }

    throw error
  }
}

async function loadTenantRegistryForRouting(
  workspaceId: string
): Promise<TenantRegistryRouteRow | null> {
  const client = await getPool().connect()

  try {
    return await transactionWithContext(
      client,
      { workspaceId, actor: "service" },
      (scoped) =>
        queryOne<TenantRegistryRouteRow>(
          scoped,
          `select workspace_id, storage_mode::text as storage_mode, status,
                  connection_string_encrypted, neon_project_id, retained_until
           from public.tenant_databases
           where workspace_id = $1`,
          [workspaceId]
        )
    )
  } finally {
    client.release()
  }
}

let tenantRouter: TenantRouter | null = null

function getTenantRouter(): TenantRouter {
  if (!tenantRouter) {
    tenantRouter = createTenantRouter({
      getSharedPool: getPool,
      loadRegistry: loadTenantRegistryForRouting,
      decrypt: decryptTenantConnectionString,
    })
  }
  return tenantRouter
}

/**
 * Premium-routing seam (Phase D): the single resolver every data path uses to
 * obtain the pool that serves a workspace.
 *
 * Shared workspaces and any call without a workspace id use the control-plane
 * pool. A DEDICATED workspace resolves its own cached Neon pool from the tenant
 * registry; retained rows get a read-only pool for the grace/export window.
 * Routing errors fail closed rather than falling back to the shared database,
 * which would read stale or partial data for a moved tenant.
 */
export async function resolveTenantPool(
  workspaceId?: string | null
): Promise<Pool> {
  return getTenantRouter().resolve(workspaceId)
}

/** Ends cached tenant pools (shutdown/tests). */
export async function closeTenantPools(): Promise<void> {
  if (tenantRouter) {
    await tenantRouter.closeAll()
    tenantRouter = null
  }
}

/**
 * Checks out a pooled client and runs `fn` in a transaction scoped to the
 * caller's claims. Business data paths use this so a DEDICATED workspace lands
 * in its own database.
 */
export async function withTenantTransaction<T>(
  context: TenantContext,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const pool = await resolveTenantPool(context.workspaceId)
  const client = await pool.connect()

  try {
    return await transactionWithContext(client, context, fn)
  } finally {
    client.release()
  }
}

/**
 * Runs a transaction on the shared control-plane database regardless of the
 * workspace id in the context. Auth, workspaces, billing, plans/entitlements,
 * admin, marketplace and tenant-routing queries use this; they never move to a
 * tenant database.
 */
export async function withControlPlaneTransaction<T>(
  context: TenantContext,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect()

  try {
    return await transactionWithContext(client, context, fn)
  } finally {
    client.release()
  }
}

/**
 * Runs `fn` in a transaction carrying `app.actor = 'service'`.
 *
 * Payment webhooks, outbox delivery and maintenance sweeps have no user session
 * but still need tenant scope. Marking the actor explicitly keeps them
 * distinguishable from user requests in RLS policies and audit records instead
 * of passing them off as anonymous.
 */
export async function withServiceTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  context: Omit<TenantContext, "actor"> = {}
): Promise<T> {
  return withTenantTransaction({ ...context, actor: "service" }, fn)
}

/**
 * Runs `fn` in a transaction carrying `app.actor = 'public'`. Used by public
 * catalogue reads, which the baseline policies expose without a session.
 */
export async function withPublicTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  return withTenantTransaction({ actor: "public" }, fn)
}
