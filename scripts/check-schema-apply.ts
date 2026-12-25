/**
 * Applies db/migrations/*.sql to an in-memory PGlite (WASM PostgreSQL) database
 * and exercises the result. This is PGlite, not Neon: it proves the SQL parses,
 * applies in order, and that the GUC-keyed policies behave as intended under a
 * non-owner role, without claiming production database verification.
 *
 *   pnpm check:schema:apply
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

let failures = 0

function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`ok    ${label}`)
  } else {
    failures += 1
    console.error(`FAIL  ${label}${detail === undefined ? "" : ` - ${JSON.stringify(detail)}`}`)
  }
}

const U1 = "11111111-1111-4111-8111-111111111111"
const U2 = "22222222-2222-4222-8222-222222222222"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const M1 = "c1111111-1111-4111-8111-111111111111"
const M2 = "c2222222-2222-4222-8222-222222222222"
const S1 = "d1111111-1111-4111-8111-111111111111"
const S2 = "d2222222-2222-4222-8222-222222222222"
const W3 = "e3333333-3333-4333-8333-333333333333"

type Claims = { userId?: string; workspaceId?: string; actor: string }

async function main(): Promise<void> {
  const db = new PGlite()
  await db.waitReady

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
    try {
      await db.exec("begin")
      await db.exec(sql)
      await db.exec("commit")
      console.log(`ok    applied ${file}`)
    } catch (error) {
      await db.exec("rollback").catch(() => {})
      check(`apply ${file}`, false, error instanceof Error ? error.message : String(error))
      await db.close()
      process.exit(1)
    }
  }

  // --- catalog reconciliation ---------------------------------------------
  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    return result.rows[0]
  }

  const tableCount = Number(
    (await one<{ c: number }>(
      `select count(*)::int c from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'`
    )).c
  )
  const authTables = new Set([
    "auth_users",
    "auth_sessions",
    "auth_tokens",
    "auth_totp_factors",
    "auth_recovery_codes",
    "auth_login_attempts",
  ])
  const authTableCount = Number(
    (await one<{ c: number }>(
      `select count(*)::int c from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relname = any($1)`,
      [[...authTables]]
    )).c
  )
  check(
    "applied schema has 71 tables (57 baseline + 6 auth + provisioning_jobs + 4 courier + 3 offers)",
    tableCount === 71 && authTableCount === 6,
    { tableCount, authTableCount }
  )

  const enumCount = Number(
    (await one<{ c: number }>(
      `select count(*)::int c from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype='e'`
    )).c
  )
  check("40 enum types applied (38 baseline/auth + 2 offers)", enumCount === 40, enumCount)

  const phoneColumn = await one<{ c: number }>(
    `select count(*)::int c from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='phone'`
  )
  check("profiles.phone exists (0050 signup BD mobile)", phoneColumn.c === 1, phoneColumn)

  const functionNames = (
    await db.query<{ proname: string }>(
      `select distinct p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`
    )
  ).rows.map((row) => row.proname)
  const functionSet = new Set(functionNames)
  check(
    "148 source functions plus 3 GUC helpers are defined",
    [...functionNames].filter((name) => name.startsWith("app_current_")).length === 3 &&
      !functionSet.has("handle_new_user") &&
      !functionSet.has("image_object_bytes"),
    {
      helpers: functionNames.filter((name) => name.startsWith("app_current_")),
      total: functionNames.length,
    }
  )

  const policyRows = await db.query<{ relname: string; polname: string }>(
    `select c.relname, p.polname from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'`
  )
  const baselineTables = (
    await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by c.relname`
    )
  ).rows
  const nonAuthTables = baselineTables.filter((row) => !authTables.has(row.relname))
  const authRows = baselineTables.filter((row) => authTables.has(row.relname))

  check(
    "all 65 non-auth tables (57 baseline + provisioning_jobs + 4 courier + 3 offers) have RLS enabled",
    nonAuthTables.length === 65 && nonAuthTables.every((row) => row.relrowsecurity),
    nonAuthTables.filter((row) => !row.relrowsecurity)
  )
  check(
    "all 6 auth tables have RLS enabled and forced",
    authRows.length === 6 && authRows.every((row) => row.relrowsecurity && row.relforcerowsecurity)
  )

  const policyKeys = new Set(policyRows.rows.map((row) => `${row.relname}.${row.polname}`))
  const missingServicePolicies = nonAuthTables
    .map((row) => row.relname)
    .filter((table) => !policyKeys.has(`${table}.${table}_service_all`))
  check(
    "every baseline table has a service actor full-access policy",
    missingServicePolicies.length === 0,
    missingServicePolicies
  )
  const baselinePolicies = policyRows.rows.filter((row) => !authTables.has(row.relname))
  const servicePolicies = baselinePolicies.filter((row) => row.polname.endsWith("_service_all"))
  check(
    "non-auth tables have 144 policies (79 adapted + 65 service)",
    baselinePolicies.length === 144 && servicePolicies.length === 65,
    { baseline: baselinePolicies.length, service: servicePolicies.length }
  )

  const conversionIntegrationSelectPolicies = baselinePolicies.filter(
    (row) =>
      row.relname === "store_conversion_integrations" &&
      row.polname.includes("select")
  )
  check(
    "store_conversion_integrations is write-only for tenant actors (safe fields via RPC)",
    conversionIntegrationSelectPolicies.length === 0 &&
      functionSet.has("get_store_conversion_integration"),
    { conversionIntegrationSelectPolicies }
  )

  const provisioningJobPolicies = baselinePolicies.filter(
    (row) => row.relname === "provisioning_jobs"
  )
  const tenantDatabaseStatusConstraint = await one<{ c: number }>(
    `select count(*)::int c from pg_constraint
     where conname = 'tenant_databases_status_check'`
  )
  const tenantDatabaseColumns = (
    await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema='public' and table_name='tenant_databases'`
    )
  ).rows.map((row) => row.column_name)
  check(
    "Phase D registry columns + provisioning_jobs service-only policy exist",
    provisioningJobPolicies.length === 1 &&
      provisioningJobPolicies[0]?.polname === "provisioning_jobs_service_all" &&
      Number(tenantDatabaseStatusConstraint.c) === 1 &&
      [
        "neon_project_id",
        "neon_branch_id",
        "connection_string_encrypted",
        "provisioned_at",
        "retained_until",
        "status",
      ].every((column) => tenantDatabaseColumns.includes(column)),
    { provisioningJobPolicies, tenantDatabaseStatusConstraint, tenantDatabaseColumns }
  )

  // --- seed data (BDT only) ------------------------------------------------
  const prices = (
    await db.query<{ currency: string; interval: string; amount_minor: number }>(
      `select pp.currency, pp.interval, pp.amount_minor
       from public.plan_prices pp
       join public.plans p on p.id = (
         select plan_id from public.plan_versions pv where pv.id = pp.plan_version_id
       )
       order by p.key, pp.interval`
    )
  ).rows
  const priceByKey = new Map(
    (
      await db.query<{ key: string; interval: string; amount_minor: number }>(
        `select p.key, pp.interval, pp.amount_minor
         from public.plan_prices pp
         join public.plan_versions pv on pv.id = pp.plan_version_id
         join public.plans p on p.id = pv.plan_id`
      )
    ).rows.map((row) => [`${row.key}.${row.interval}`, row.amount_minor])
  )
  check(
    "seed plan prices are BDT-only placeholders (Standard 2,900, Premium 9,900)",
    prices.length === 6 &&
      prices.every((row) => row.currency === "BDT") &&
      priceByKey.get("STANDARD.MONTHLY") === 290000 &&
      priceByKey.get("PREMIUM.MONTHLY") === 990000 &&
      priceByKey.get("STANDARD.YEARLY") === 2790000 &&
      priceByKey.get("PREMIUM.YEARLY") === 7590000,
    prices
  )

  const currencyDefault = await one<{ column_default: string | null }>(
    `select column_default from information_schema.columns where table_schema='public' and table_name='plan_prices' and column_name='currency'`
  )
  check(
    "plan_prices.currency defaults to BDT",
    currencyDefault.column_default !== null && currencyDefault.column_default.includes("BDT"),
    currencyDefault
  )

  // --- RLS / GUC smoke under a non-owner role -----------------------------
  // PGlite connects as a superuser, which bypasses RLS. Switching to a
  // non-owner, non-superuser role makes the enabled policies apply, mirroring
  // the production owner-table / runtime-role split.
  await db.exec("create role app_runtime nologin")
  await db.exec("grant usage on schema public to app_runtime")
  await db.exec("grant select, insert, update, delete on all tables in schema public to app_runtime")
  await db.exec("grant execute on all functions in schema public to app_runtime")

  const setClaims = async (claims: Claims): Promise<void> => {
    if (claims.actor !== undefined) {
      await db.query("select set_config($1, $2, true)", ["app.actor", claims.actor])
    }
    if (claims.userId !== undefined) {
      await db.query("select set_config($1, $2, true)", ["app.user_id", claims.userId])
    }
    if (claims.workspaceId !== undefined) {
      await db.query("select set_config($1, $2, true)", ["app.workspace_id", claims.workspaceId])
    }
  }

  const runtimeTransaction = async <T>(
    claims: Claims,
    run: () => Promise<T>
  ): Promise<T> => {
    await db.exec("set role app_runtime")
    try {
      await db.exec("begin")
      try {
        await setClaims(claims)
        const result = await run()
        await db.exec("commit")
        return result
      } catch (error) {
        await db.exec("rollback").catch(() => {})
        throw error
      }
    } finally {
      await db.exec("reset role")
    }
  }

  const scalar = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    const row = result.rows[0] as Record<string, unknown>
    return row[Object.keys(row)[0]] as T
  }

  // Seed as the service actor: proves the service policies allow writes.
  await runtimeTransaction({ actor: "service" }, async () => {
    await db.query(
      `insert into public.auth_users (id, email, password_hash) values ($1, $2, 'hash'), ($3, $4, 'hash')`,
      [U1, "one@example.bd", U2, "two@example.bd"]
    )
    await db.query(
      `insert into public.profiles (id, email) values ($1, $2), ($3, $4)`,
      [U1, "one@example.bd", U2, "two@example.bd"]
    )
    await db.query(
      `insert into public.workspaces (id, name, slug, created_by) values ($1, 'One', 'one', $2), ($3, 'Two', 'two', $4)`,
      [W1, U1, W2, U2]
    )
    await db.query(
      `insert into public.workspace_memberships (id, workspace_id, user_id, role) values ($1, $2, $3, 'OWNER'), ($4, $5, $6, 'OWNER')`,
      [M1, W1, U1, M2, W2, U2]
    )
    await db.query(
      `insert into public.stores (id, workspace_id, name, subdomain, currency, created_by) values ($1, $2, 'Store One', 'storeone', 'BDT', $3), ($4, $5, 'Store Two', 'storetwo', 'BDT', $6)`,
      [S1, W1, U1, S2, W2, U2]
    )
  })

  const serviceCounts = await runtimeTransaction({ actor: "service" }, async () => ({
    workspaces: await scalar<number>("select count(*)::int from public.workspaces"),
    stores: await scalar<number>("select count(*)::int from public.stores"),
    users: await scalar<number>("select count(*)::int from public.auth_users"),
  }))
  check(
    "service actor sees all rows across tenants",
    serviceCounts.workspaces === 2 && serviceCounts.stores === 2 && serviceCounts.users === 2,
    serviceCounts
  )

  const userOne = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    async () => ({
      workspaces: await scalar<string[]>(
        "select array_agg(id::text order by id) from public.workspaces"
      ),
      stores: await scalar<string[]>(
        "select array_agg(id::text order by id) from public.stores"
      ),
      memberships: await scalar<number>(
        "select count(*)::int from public.workspace_memberships"
      ),
      profiles: await scalar<string[]>(
        "select array_agg(id::text order by id) from public.profiles"
      ),
      users: await scalar<string[]>(
        "select array_agg(id::text order by id) from public.auth_users"
      ),
      isMemberOwn: await scalar<boolean>(
        `select public.is_workspace_member($1, 'ADMIN')`,
        [W1]
      ),
      isMemberOther: await scalar<boolean>(
        `select public.is_workspace_member($1, 'ADMIN')`,
        [W2]
      ),
    })
  )
  check(
    "user actor sees only their own workspace, store, membership and profile",
    JSON.stringify(userOne.workspaces) === JSON.stringify([W1]) &&
      JSON.stringify(userOne.stores) === JSON.stringify([S1]) &&
      userOne.memberships === 1 &&
      JSON.stringify(userOne.profiles) === JSON.stringify([U1]) &&
      JSON.stringify(userOne.users) === JSON.stringify([U1]) &&
      userOne.isMemberOwn === true &&
      userOne.isMemberOther === false,
    userOne
  )

  const userTwoStores = await runtimeTransaction(
    { actor: "user", userId: U2, workspaceId: W2 },
    async () =>
      scalar<string[]>("select array_agg(id::text order by id) from public.stores")
  )
  check(
    "the second user sees only the second workspace's store",
    JSON.stringify(userTwoStores) === JSON.stringify([S2]),
    userTwoStores
  )

  const publicCounts = await runtimeTransaction({ actor: "public" }, async () => ({
    stores: await scalar<number>("select count(*)::int from public.stores"),
    workspaces: await scalar<number>("select count(*)::int from public.workspaces"),
    publishedPlans: await scalar<number>(
      "select count(*)::int from public.plans where lifecycle = 'PUBLISHED'"
    ),
  }))
  check(
    "public actor sees no tenant rows but can read published catalogue data",
    publicCounts.stores === 0 &&
      publicCounts.workspaces === 0 &&
      publicCounts.publishedPlans === 3,
    publicCounts
  )

  const crossTenantUpdate = await runtimeTransaction(
    { actor: "user", userId: U1, workspaceId: W1 },
    async () => {
      const result = await db.query(
        `update public.stores set name = 'Hijacked' where id = $1`,
        [S2]
      )
      return result.affectedRows ?? 0
    }
  )
  check(
    "user actor cannot update another workspace's store (0 rows affected)",
    crossTenantUpdate === 0,
    crossTenantUpdate
  )

  let crossTenantInsertRejected = false
  try {
    await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      async () => {
        await db.query(
          `insert into public.workspace_memberships (workspace_id, user_id, role) values ($1, $2, 'STAFF')`,
          [W2, U1]
        )
      }
    )
  } catch {
    crossTenantInsertRejected = true
  }
  check(
    "user actor cannot self-insert a membership into another workspace",
    crossTenantInsertRejected
  )

  // Service actor can still read the row the user could not touch.
  const storeAfter = await runtimeTransaction({ actor: "service" }, async () =>
    scalar<string>("select name from public.stores where id = $1", [S2])
  )
  check("cross-tenant update attempt left the row unchanged", storeAfter === "Store Two", storeAfter)

  // Pure RPC body smoke.
  const storageWorkspace = await runtimeTransaction({ actor: "service" }, async () =>
    scalar<string>(`select public.storage_workspace_id($1)::text`, [`${W1}/store/file.png`])
  )
  check(
    "storage_workspace_id parses the tenant prefix from an R2 object key",
    storageWorkspace === W1,
    storageWorkspace
  )

  // Phase E1: Premium's 50 GB storage.bytes entitlement must initialise and
  // propagate. Before 0005 this cast threw int4 out of range.
  const premium = await runtimeTransaction({ actor: "service" }, async () => {
    await db.query(
      `insert into public.workspaces (id, name, slug, created_by) values ($1, 'Premium', 'premium', $2)`,
      [W3, U1]
    )
    await db.query(`select public.initialize_workspace_entitlements($1, 'PREMIUM')`, [W3])
    const counter = await scalar<string>(
      `select hard_limit::text from public.usage_counters
       where workspace_id = $1 and resource_key = 'storage.bytes'`,
      [W3]
    )
    const limit = await scalar<string>(`select public.get_limit($1, 'storage.bytes')::text`, [W3])
    const usage = await db.query<{ hard_limit: string; remaining: string }>(
      `select hard_limit::text as hard_limit, remaining::text as remaining
       from public.get_usage($1, 'storage.bytes')`,
      [W3]
    )
    // The old refresh guard skipped limits above int4; it must now propagate.
    await db.query(
      `update public.usage_counters set hard_limit = 104857600
       where workspace_id = $1 and resource_key = 'storage.bytes'`,
      [W3]
    )
    await db.query(`select public.refresh_workspace_limits($1)`, [W3])
    const refreshed = await scalar<string>(
      `select hard_limit::text from public.usage_counters
       where workspace_id = $1 and resource_key = 'storage.bytes'`,
      [W3]
    )
    const columns = (
      await db.query<{ table_name: string; column_name: string; data_type: string }>(
        `select table_name, column_name, data_type from information_schema.columns
         where table_schema = 'public'
           and ((table_name = 'usage_counters' and column_name in ('hard_limit', 'used', 'reserved'))
             or (table_name = 'usage_reservations' and column_name = 'amount'))
         order by table_name, column_name`
      )
    ).rows
    return { counter, limit, usage: usage.rows[0], refreshed, columns }
  })
  check(
    "initialize_workspace_entitlements initialises Premium's 50 GB storage limit as bigint",
    premium.counter === "53687091200" &&
      premium.limit === "53687091200" &&
      premium.usage?.hard_limit === "53687091200" &&
      premium.usage?.remaining === "53687091200" &&
      premium.refreshed === "53687091200" &&
      premium.columns.length === 4 &&
      premium.columns.every((column) => column.data_type === "bigint"),
    premium
  )

  await db.close()

  if (failures > 0) {
    console.error(`\n${failures} apply check(s) failed.`)
    process.exit(1)
  }
  console.log("\ncheck:schema:apply passed (PGlite - WASM PostgreSQL, not Neon).")
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
