/**
 * Phase E1: usage limits and counters are bigint, so Premium's 50 GB storage
 * entitlement initialises and propagates.
 *
 * Runs the real migrations in an in-memory PGlite (WASM PostgreSQL, not Neon)
 * and exercises the affected functions end to end. Before migration 0005,
 * `initialize_workspace_entitlements(workspace, 'PREMIUM')` threw "integer out
 * of range" on `storage.bytes = 53687091200`, and `refresh_workspace_limits`
 * skipped any limit above int4.
 *
 *   pnpm test:units
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import { createChecker } from "../helpers/env.ts"

const { check, finish } = createChecker()

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")
const USER = "11111111-1111-4111-8111-111111111111"
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

const PREMIUM_STORAGE_BYTES = "53687091200"
const STANDARD_STORAGE_BYTES = "5368709120"
const FREE_STORAGE_BYTES = "104857600"

async function scalar<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const result = await db.query<T>(sql, params)
  const row = result.rows[0] as Record<string, unknown>
  return row[Object.keys(row)[0]] as T
}

async function main(): Promise<void> {
  const db = new PGlite()
  await db.waitReady

  try {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()

    for (const file of files) {
      await db.exec("begin")
      try {
        await db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"))
        await db.exec("commit")
      } catch (error) {
        await db.exec("rollback").catch(() => {})
        throw new Error(
          `${file}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    check(
      "0005 migration is present in filename order",
      files.includes("0005_usage_bigint.sql"),
      files
    )

    // Service actor: assert_usage_access trusts an unauthenticated service
    // claim, which is how the maintenance/checkout paths call these functions.
    await db.query("select set_config('app.actor', 'service', false)")

    // --- int4 audit -------------------------------------------------------
    const wideColumns = (
      await db.query<{ table_name: string; column_name: string; data_type: string }>(
        `select table_name, column_name, data_type from information_schema.columns
         where table_schema = 'public'
           and ((table_name = 'usage_counters' and column_name in ('hard_limit', 'used', 'reserved'))
             or (table_name = 'usage_reservations' and column_name = 'amount')
             or (table_name = 'product_images' and column_name = 'byte_size'))
         order by table_name, column_name`
      )
    ).rows

    check(
      "usage limit/counter columns and product_images.byte_size are bigint",
      wideColumns.length === 5 && wideColumns.every((row) => row.data_type === "bigint"),
      wideColumns
    )

    const functionTypes = (
      await db.query<{ proname: string; result: string }>(
        `select p.proname, format_type(p.prorettype, null) as result
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('limit_value_of', 'get_limit', 'workspace_storage_bytes')
         order by p.proname`
      )
    ).rows

    check(
      "limit readers return bigint",
      functionTypes.length === 3 &&
        functionTypes.every((row) => row.result === "bigint"),
      functionTypes
    )

    const getUsageResult = await scalar<string>(
      db,
      `select pg_get_function_result(p.oid)
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'get_usage'`
    )

    check(
      "get_usage returns bigint counters",
      getUsageResult.includes("used bigint") &&
        getUsageResult.includes("reserved bigint") &&
        getUsageResult.includes("hard_limit bigint") &&
        getUsageResult.includes("remaining bigint"),
      getUsageResult
    )

    const reserveAmountType = (
      await db.query<{ type: string }>(
        `select format_type(t, null) as type
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
         cross join unnest(p.proargtypes::oid[]) as t
         join pg_type ty on ty.oid = t
         where n.nspname = 'public' and p.proname = 'reserve_usage' and ty.typname = 'int8'`
      )
    ).rows

    check(
      "reserve_usage takes a bigint amount (single overload, no int4 twin)",
      reserveAmountType.length === 1 &&
        Number(
          await scalar<number>(db, `select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'reserve_usage'`)
        ) === 1,
      reserveAmountType
    )

    const countColumns = (
      await db.query<{ table_name: string; column_name: string; data_type: string }>(
        `select table_name, column_name, data_type from information_schema.columns
         where table_schema = 'public'
           and ((table_name = 'orders' and column_name = 'order_sequence')
             or (table_name = 'report_store_daily' and column_name = 'page_views')
             or (table_name = 'stores' and column_name = 'name'))
         order by table_name, column_name`
      )
    ).rows

    check(
      "count-scale columns stay integer/non-byte as intended",
      countColumns.some(
        (row) => row.table_name === "orders" && row.data_type === "integer"
      ) &&
        countColumns.some(
          (row) =>
            row.table_name === "report_store_daily" && row.data_type === "integer"
        ),
      countColumns
    )

    // --- Premium init -----------------------------------------------------
    await db.query(
      `insert into public.auth_users (id, email, password_hash) values ($1, 'premium@example.bd', 'hash')`,
      [USER]
    )
    await db.query(
      `insert into public.profiles (id, email, full_name) values ($1, 'premium@example.bd', 'Premium')`,
      [USER]
    )
    await db.query(
      `insert into public.workspaces (id, name, slug, created_by) values ($1, 'Premium', 'premium', $2)`,
      [WS, USER]
    )

    await db.query(`select public.initialize_workspace_entitlements($1, 'PREMIUM')`, [WS])

    const stored = await scalar<string>(
      db,
      `select hard_limit::text from public.usage_counters
       where workspace_id = $1 and resource_key = 'storage.bytes'`,
      [WS]
    )
    const limit = await scalar<string>(
      db,
      `select public.get_limit($1, 'storage.bytes')::text`,
      [WS]
    )
    const usage = (
      await db.query<{ used: string; reserved: string; hard_limit: string; remaining: string }>(
        `select used::text as used, reserved::text as reserved,
                hard_limit::text as hard_limit, remaining::text as remaining
         from public.get_usage($1, 'storage.bytes')`,
        [WS]
      )
    ).rows[0]

    check(
      "initialize_workspace_entitlements(PREMIUM) stores 50 GB as bigint",
      stored === PREMIUM_STORAGE_BYTES &&
        limit === PREMIUM_STORAGE_BYTES &&
        usage?.hard_limit === PREMIUM_STORAGE_BYTES &&
        usage?.remaining === PREMIUM_STORAGE_BYTES &&
        usage?.used === "0" &&
        usage?.reserved === "0",
      { stored, limit, usage }
    )

    const standard = (
      await db.query<{ value: string }>(
        `select pe.value::text as value
         from public.plans p
         join public.plan_versions pv on pv.plan_id = p.id
         join public.plan_entitlements pe on pe.plan_version_id = pv.id
         where p.key = 'STANDARD' and pv.lifecycle = 'PUBLISHED'
           and pe.feature_key = 'storage.bytes'
         order by pv.version desc limit 1`
      )
    ).rows[0]?.value
    const free = (
      await db.query<{ value: string }>(
        `select pe.value::text as value
         from public.plans p
         join public.plan_versions pv on pv.plan_id = p.id
         join public.plan_entitlements pe on pe.plan_version_id = pv.id
         where p.key = 'FREE' and pv.lifecycle = 'PUBLISHED'
           and pe.feature_key = 'storage.bytes'
         order by pv.version desc limit 1`
      )
    ).rows[0]?.value

    check(
      "seeded storage limits are 100 MB / 5 GB / 50 GB",
      free === FREE_STORAGE_BYTES && standard === STANDARD_STORAGE_BYTES,
      { free, standard }
    )

    // The old int4 skip guard left a plan upgrade's counter at 100 MB.
    await db.query(
      `update public.usage_counters set hard_limit = $1
       where workspace_id = $2 and resource_key = 'storage.bytes'`,
      [104857600, WS]
    )
    await db.query(`select public.refresh_workspace_limits($1)`, [WS])
    const refreshed = await scalar<string>(
      db,
      `select hard_limit::text from public.usage_counters
       where workspace_id = $1 and resource_key = 'storage.bytes'`,
      [WS]
    )

    check(
      "refresh_workspace_limits propagates a limit above int4",
      refreshed === PREMIUM_STORAGE_BYTES,
      refreshed
    )

    // reserve_usage now handles byte-scale amounts and stores them in the
    // bigint reservation column.
    const reservationAmount = "4294967296"
    const reservationId = await scalar<string>(
      db,
      `select public.reserve_usage($1, 'storage.bytes', $2::bigint, 'bigint-reservation')::text`,
      [WS, reservationAmount]
    )
    const reservationRow = (
      await db.query<{ amount: string; used: string; reserved: string }>(
        `select r.amount::text as amount, c.used::text as used, c.reserved::text as reserved
         from public.usage_reservations r
         join public.usage_counters c on c.id = r.counter_id
         where r.id = $1`,
        [reservationId]
      )
    ).rows[0]

    check(
      "reserve_usage accepts and stores a byte-scale amount beyond int4",
      Boolean(reservationId) &&
        reservationRow?.amount === reservationAmount &&
        reservationRow?.reserved === reservationAmount &&
        reservationRow?.used === "0",
      { reservationId, reservationRow }
    )

    const usageAfterReserve = (
      await db.query<{ remaining: string }>(
        `select remaining::text as remaining from public.get_usage($1, 'storage.bytes')`,
        [WS]
      )
    ).rows[0]

    check(
      "get_usage remaining subtracts the bigint reservation from the 50 GB limit",
      usageAfterReserve?.remaining === String(53687091200 - 4294967296),
      usageAfterReserve
    )

    // A lapsed period re-opens with the bigint limits intact.
    await db.query(
      `update public.usage_periods
       set period_start = date_trunc('month', now()) - interval '2 months',
           period_end = date_trunc('month', now()) - interval '1 month'
       where workspace_id = $1`,
      [WS]
    )
    await db.query(`select public.ensure_usage_period($1)`, [WS])
    const reopened = await scalar<string>(
      db,
      `select hard_limit::text from public.usage_counters
       where workspace_id = $1 and resource_key = 'storage.bytes'
         and period_start <= now() and period_end > now()`,
      [WS]
    )

    check(
      "ensure_usage_period opens the next period with the 50 GB bigint limit",
      reopened === PREMIUM_STORAGE_BYTES,
      reopened
    )
  } finally {
    await db.close()
  }

  finish("entitlements-bigint")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
