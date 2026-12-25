/**
 * PGlite execution harness for the Neon isolation suites.
 *
 * PGlite is WASM PostgreSQL, not Neon. Each suite gets a fresh in-memory
 * instance, applies db/migrations in filename order, and runs every query
 * through the same non-owner `app_runtime` role + transaction-local GUC claims
 * that lib/db/tenant.ts sets in production (`app.actor`, `app.user_id`,
 * `app.workspace_id`). That makes RLS policies and SECURITY DEFINER functions
 * behave like the Neon runtime split instead of like a superuser shell.
 *
 * A real Neon branch run is still the deployment verification; this harness is
 * the local execution engine so every legacy isolation assertion stays
 * runnable without Postgres, Docker or Neon credentials.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import { databaseError, type DatabaseErrorInfo } from "../../lib/db/errors.ts"
import type { QueryClient } from "../../lib/db/query.ts"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

export type Actor = "user" | "service" | "public"

export type Claims = {
  actor?: Actor
  userId?: string
  workspaceId?: string
}

export type HarnessResult = {
  rows: unknown[]
  rowCount: number
}

export type HarnessClient = {
  query(text: string, values?: unknown[]): Promise<HarnessResult>
}

export type IsolationDb = {
  raw: PGlite
  /** Owner/superuser read (PostgREST service-role inspection equivalent). */
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T[]>
  one<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T | null>
  scalar<T = unknown>(sql: string, params?: unknown[]): Promise<T>
  actor<T>(claims: Claims, run: (client: HarnessClient) => Promise<T>): Promise<T>
  service<T>(run: (client: HarnessClient) => Promise<T>): Promise<T>
  user<T>(
    userId: string,
    workspaceId: string | undefined,
    run: (client: HarnessClient) => Promise<T>
  ): Promise<T>
  publicActor<T>(run: (client: HarnessClient) => Promise<T>): Promise<T>
  close(): Promise<void>
}

function claimsFor(context: Claims): Array<[string, string]> {
  const actor = context.actor ?? (context.userId ? "user" : "public")
  const claims: Array<[string, string]> = []

  if (context.userId !== undefined) {
    claims.push(["app.user_id", context.userId])
  }

  if (context.workspaceId !== undefined) {
    claims.push(["app.workspace_id", context.workspaceId])
  }

  claims.push(["app.actor", actor])
  return claims
}

function asQueryClient(client: HarnessClient): QueryClient {
  return {
    async query(text, params) {
      const result = await client.query(text, params ?? [])
      return { rows: result.rows }
    },
  }
}

export async function createIsolationDb(): Promise<IsolationDb> {
  const raw = new PGlite()
  await raw.waitReady

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")

    try {
      await raw.exec("begin")
      await raw.exec(sql)
      await raw.exec("commit")
    } catch (error) {
      await raw.exec("rollback").catch(() => {})
      await raw.close().catch(() => {})
      throw new Error(
        `apply ${file}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  // Mirror the migration runner's ledger so health probes can read it.
  await raw.exec(`
    create table if not exists public.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now(),
      checksum text not null
    );
  `)
  for (const file of files) {
    await raw.query(
      `insert into public.schema_migrations (name, checksum)
       values ($1, $2)
       on conflict (name) do nothing`,
      [file, `pglite-isolation:${file}`]
    )
  }

  // The production split: table owner runs migrations, non-owner runtime role
  // is subject to RLS. The broad grants mirror DEPLOYING.md's runtime role
  // setup so the suite tests the actual deployed privilege model.
  await raw.exec("create role app_runtime nologin")
  await raw.exec("grant usage on schema public to app_runtime")
  await raw.exec(
    "grant select, insert, update, delete on all tables in schema public to app_runtime"
  )
  await raw.exec(
    "grant usage, select on all sequences in schema public to app_runtime"
  )
  await raw.exec("grant execute on all functions in schema public to app_runtime")

  const adapter: HarnessClient = {
    async query(text, params = []) {
      const result = await raw.query(text, params)
      const affectedRows = (result as { affectedRows?: number }).affectedRows
      return {
        rows: result.rows as unknown[],
        rowCount: affectedRows ?? 0,
      }
    },
  }

  const actor = async <T>(
    claims: Claims,
    run: (client: HarnessClient) => Promise<T>
  ): Promise<T> => {
    await raw.exec("set role app_runtime")

    try {
      await raw.exec("begin")

      try {
        for (const [name, value] of claimsFor(claims)) {
          await raw.query("select set_config($1, $2, true)", [name, value])
        }

        const result = await run(adapter)
        await raw.exec("commit")
        return result
      } catch (error) {
        await raw.exec("rollback").catch(() => {})
        throw error
      }
    } finally {
      await raw.exec("reset role")
    }
  }

  const query = async <T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> => {
    const result = await raw.query<T>(sql, params)
    return result.rows
  }

  const one = async <T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> => {
    const rows = await query<T>(sql, params)
    return rows[0] ?? null
  }

  const scalar = async <T = unknown>(
    sql: string,
    params: unknown[] = []
  ): Promise<T> => {
    const row = await one<Record<string, unknown>>(sql, params)
    if (!row) return undefined as T
    const values = Object.values(row)
    return (values[0] as T) ?? (undefined as T)
  }

  return {
    raw,
    query,
    one,
    scalar,
    actor,
    service: (run) => actor({ actor: "service" }, run),
    user: (userId, workspaceId, run) =>
      actor({ actor: "user", userId, workspaceId }, run),
    publicActor: (run) => actor({ actor: "public" }, run),
    close: async () => {
      await raw.close()
    },
  }
}

export { asQueryClient }

export function createChecker() {
  let failures = 0
  let passes = 0

  return {
    check(label: string, passed: boolean, detail?: unknown) {
      if (passed) {
        passes += 1
        console.log(`  PASS  ${label}`)
        return
      }

      failures += 1
      console.error(`  FAIL  ${label}`)
      if (detail !== undefined) {
        console.error(`        ${JSON.stringify(detail)}`)
      }
    },
    get failures() {
      return failures
    },
    get passes() {
      return passes
    },
    finish(suiteName: string) {
      console.log()
      if (failures > 0) {
        console.error(
          `${failures} ${suiteName} check(s) failed (${passes} passed, ${failures + passes} total).`
        )
        process.exit(1)
      }

      console.log(
        `All ${passes} ${suiteName} checks passed (${passes} total).`
      )
    },
  }
}

export async function withIsolationDb<T>(
  run: (db: IsolationDb) => Promise<T>
): Promise<T> {
  const db = await createIsolationDb()
  try {
    return await run(db)
  } finally {
    await db.close()
  }
}

export type Attempt<T> =
  | { ok: true; value: T }
  | {
      ok: false
      code?: string
      message: string
      error: DatabaseErrorInfo
    }

export async function attempt<T>(run: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    const info = databaseError(error)
    return {
      ok: false,
      code: info.code,
      message: info.message,
      error: info,
    }
  }
}

export async function expectCode(
  run: () => Promise<unknown>,
  expected: string
): Promise<{ ok: boolean; error?: DatabaseErrorInfo }> {
  const result = await attempt(run)
  if (result.ok) return { ok: false }
  return { ok: result.code === expected, error: result.error }
}

export function errorCode(result: Attempt<unknown>): string | undefined {
  return result.ok ? undefined : result.code
}

export function errorMessage(result: Attempt<unknown>): string | undefined {
  return result.ok ? undefined : result.message
}

export type SeededUser = {
  id: string
  email: string
  fullName: string | null
}

export async function seedUser(
  db: IsolationDb,
  input: {
    id?: string
    email: string
    fullName?: string | null
    isPlatformAdmin?: boolean
  }
): Promise<SeededUser> {
  const fullName = input.fullName ?? input.email.split("@")[0] ?? null

  return db.service(async (client) => {
    const authResult = input.id
      ? await client.query(
          `insert into public.auth_users (id, email, password_hash, is_platform_admin)
           values ($1, $2, 'hash', $3)
           returning id::text as id`,
          [input.id, input.email, input.isPlatformAdmin ?? false]
        )
      : await client.query(
          `insert into public.auth_users (email, password_hash, is_platform_admin)
           values ($1, 'hash', $2)
           returning id::text as id`,
          [input.email, input.isPlatformAdmin ?? false]
        )

    const id = (authResult.rows[0] as { id: string }).id

    await client.query(
      `insert into public.profiles (id, email, full_name)
       values ($1, $2, $3)
       on conflict (id) do nothing`,
      [id, input.email, fullName]
    )

    if (input.isPlatformAdmin) {
      await client.query(
        `insert into public.platform_admins (user_id, email, note)
         values ($1, $2, 'test operator')
         on conflict do nothing`,
        [id, input.email]
      )
    }

    return { id, email: input.email, fullName }
  })
}

export async function grantPlatformAdmin(
  db: IsolationDb,
  userId: string,
  email: string,
  note = "test operator"
): Promise<void> {
  await db.service(async (client) => {
    await client.query(
      `update public.auth_users set is_platform_admin = true where id = $1`,
      [userId]
    )
    await client.query(
      `insert into public.platform_admins (user_id, email, note)
       values ($1, $2, $3)
       on conflict (user_id) do update
         set email = excluded.email, note = excluded.note, revoked_at = null`,
      [userId, email, note]
    )
  })
}

export async function createWorkspaceFor(
  db: IsolationDb,
  input: {
    userId: string
    name: string
    slug: string
    planKey?: string
    interval?: "MONTHLY" | "YEARLY"
  }
): Promise<{
  id: string
  name: string
  slug: string
  status: string
  created_by: string
}> {
  return db.user(input.userId, undefined, async (client) => {
    const result = await client.query(
      `select * from public.create_workspace($1, $2, $3, $4::public.plan_interval)`,
      [
        input.name,
        input.slug,
        input.planKey ?? "FREE",
        input.interval ?? "MONTHLY",
      ]
    )
    return result.rows[0] as {
      id: string
      name: string
      slug: string
      status: string
      created_by: string
    }
  })
}

export async function addMembership(
  db: IsolationDb,
  input: {
    workspaceId: string
    userId: string
    role: "OWNER" | "ADMIN" | "STAFF"
    status?: "ACTIVE" | "INVITED" | "SUSPENDED"
  }
): Promise<string> {
  return db.service(async (client) => {
    const result = await client.query(
      `insert into public.workspace_memberships (workspace_id, user_id, role, status)
       values ($1, $2, $3::public.workspace_role, $4::public.membership_status)
       returning id::text as id`,
      [
        input.workspaceId,
        input.userId,
        input.role,
        input.status ?? "ACTIVE",
      ]
    )
    return (result.rows[0] as { id: string }).id
  })
}

export async function createStoreFor(
  db: IsolationDb,
  input: {
    userId: string
    workspaceId: string
    name: string
    subdomain: string
    currency?: string
  }
): Promise<{
  id: string
  workspace_id: string
  name: string
  subdomain: string
  status: string
  currency: string
  timezone: string
}> {
  return db.user(input.userId, input.workspaceId, async (client) => {
    const result = await client.query(
      `select * from public.create_store($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.workspaceId,
        input.name,
        input.subdomain,
        input.currency ?? "BDT",
        "en",
        "Asia/Dhaka",
        null,
      ]
    )
    return result.rows[0] as {
      id: string
      workspace_id: string
      name: string
      subdomain: string
      status: string
      currency: string
      timezone: string
    }
  })
}

export async function grantEntitlement(
  db: IsolationDb,
  input: {
    workspaceId: string
    featureKey: string
    value: unknown
    reason?: string
    issuedBy?: string | null
    endsAt?: string | null
  }
): Promise<void> {
  await db.service(async (client) => {
    await client.query(
      `insert into public.entitlement_grants
         (workspace_id, feature_key, value, reason, issued_by, ends_at)
       values ($1, $2, $3::jsonb, $4, $5, $6)`,
      [
        input.workspaceId,
        input.featureKey,
        JSON.stringify(input.value),
        input.reason ?? "isolation test",
        input.issuedBy ?? null,
        input.endsAt ?? null,
      ]
    )
  })
}

export async function planId(db: IsolationDb, key: string): Promise<string> {
  const id = await db.scalar<string>(
    "select id::text from public.plans where key = $1",
    [key]
  )
  if (!id) throw new Error(`No plan ${key}`)
  return id
}

export async function planVersion(
  db: IsolationDb,
  key: string
): Promise<string> {
  const id = await db.scalar<string>(
    `select pv.id::text
     from public.plan_versions pv
     join public.plans p on p.id = pv.plan_id
     where p.key = $1 and pv.lifecycle = 'PUBLISHED'
     order by pv.version desc
     limit 1`,
    [key]
  )
  if (!id) throw new Error(`No published plan version for ${key}`)
  return id
}

export function errorText(error: unknown): string {
  return databaseError(error).message
}
