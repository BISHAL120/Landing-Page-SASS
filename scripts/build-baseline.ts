/**
 * Generates db/migrations/0002_baseline.sql from supabase/migrations/.
 *
 * The 84 Supabase migrations remain the source of truth until cutover. This
 * script replays them, with the documented Supabase -> plain Postgres
 * adaptations applied, into an in-memory PGlite database, then introspects the
 * resulting catalog and emits a single final-state baseline. That avoids
 * hand-copying 20k lines and makes the baseline reproducible and verifiable
 * against a real PostgreSQL engine (PGlite, WASM - not Neon).
 *
 *   node --experimental-strip-types scripts/build-baseline.ts
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const SOURCE_DIR = join(ROOT, "supabase/migrations")
const OUT_FILE = join(ROOT, "db/migrations/0002_baseline.sql")

/** Files that only create/alter Supabase Storage objects, which are retired. */
const SKIP_WHOLE = new Set(["20260912000005_product_images_storage.sql"])

const HELPERS = `
-- ---------------------------------------------------------------------------
-- Application claims (lib/db/tenant.ts sets these per transaction with SET LOCAL)
-- ---------------------------------------------------------------------------

create or replace function public.app_current_actor()
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('app.actor', true), ''), 'public')
$$;

create or replace function public.app_current_user_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create or replace function public.app_current_email()
returns text
language sql
stable
set search_path = ''
as $$
  select lower(a.email)
  from public.auth_users a
  where a.id = public.app_current_user_id()
$$;
`.trim()

const HELPER_NAMES = [
  "app_current_actor",
  "app_current_user_id",
  "app_current_email",
]

// ---------------------------------------------------------------------------
// SQL statement splitter (comment, quote and dollar-quote aware)
// ---------------------------------------------------------------------------

function splitStatements(sql: string): string[] {
  const statements: string[] = []
  let start = 0
  let i = 0
  const n = sql.length

  while (i < n) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i + 2)
      i = nl === -1 ? n : nl + 1
      continue
    }

    if (ch === "/" && next === "*") {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++
          i += 2
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--
          i += 2
        } else {
          i++
        }
      }
      continue
    }

    if (ch === "'") {
      i++
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      continue
    }

    if (ch === '"') {
      i++
      while (i < n) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      continue
    }

    if (ch === "$") {
      const rest = sql.slice(i)
      const match = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
      if (match) {
        const tag = match[0]
        const close = sql.indexOf(tag, i + tag.length)
        if (close === -1) {
          i = n
          continue
        }
        i = close + tag.length
        continue
      }
    }

    if (ch === ";") {
      statements.push(sql.slice(start, i + 1))
      start = i + 1
      i++
      continue
    }

    i++
  }

  if (sql.slice(start).trim() !== "") {
    statements.push(sql.slice(start))
  }

  return statements
}

function leadingCode(statement: string): string {
  let i = 0
  const n = statement.length
  while (i < n) {
    if (/\s/.test(statement[i])) {
      i++
      continue
    }
    if (statement[i] === "-" && statement[i + 1] === "-") {
      const nl = statement.indexOf("\n", i + 2)
      i = nl === -1 ? n : nl + 1
      continue
    }
    if (statement[i] === "/" && statement[i + 1] === "*") {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (statement[i] === "/" && statement[i + 1] === "*") {
          depth++
          i += 2
        } else if (statement[i] === "*" && statement[i + 1] === "/") {
          depth--
          i += 2
        } else {
          i++
        }
      }
      continue
    }
    break
  }
  return statement.slice(i)
}

function stripComments(sql: string): string {
  let out = ""
  let i = 0
  const n = sql.length
  while (i < n) {
    if (sql[i] === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2)
      i = nl === -1 ? n : nl + 1
      out += "\n"
      continue
    }
    if (sql[i] === "/" && sql[i + 1] === "*") {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++
          i += 2
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--
          i += 2
        } else {
          i++
        }
      }
      continue
    }
    out += sql[i]
    i++
  }
  return out
}

function findClosingParen(text: string, openIndex: number): number {
  let depth = 0
  let i = openIndex
  while (i < text.length) {
    const ch = text[i]
    if (ch === "'") {
      i++
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === "(") depth++
    else if (ch === ")") {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return -1
}

function wrapPolicyExpr(text: string, keyword: string): string {
  const re = new RegExp(`\\b${keyword}\\s*\\(`, "i")
  const match = re.exec(text)
  if (!match) return text
  const open = text.indexOf("(", match.index)
  const close = findClosingParen(text, open)
  if (close === -1) throw new Error(`unbalanced ${keyword} in policy`)
  const inner = text.slice(open + 1, close)
  return (
    text.slice(0, open + 1) +
    `public.app_current_actor() = 'user' and (${inner})` +
    text.slice(close)
  )
}

function replaceSupabaseRefs(statement: string): string {
  return statement
    .replace(/auth\.users\b/g, "public.auth_users")
    .replace(/auth\.uid\(\)/g, "public.app_current_user_id()")
    .replace(/auth\.role\(\)/g, "public.app_current_actor()")
    .replace(/caller_role = 'anon'/g, "caller_role = 'public'")
    .replace(/auth\.jwt\(\)\s*->>\s*'email'/g, "public.app_current_email()")
    .replace(/storage\.foldername\(([^()]*)\)/g, "string_to_array($1, '/')")
}

function transformPolicy(statement: string): string | null {
  const code = stripComments(statement)
  if (/\bon\s+storage\.objects\b/i.test(code)) return null

  const roleMatch =
    /\bto\s+((?:anon|authenticated|service_role)(?:\s*,\s*(?:anon|authenticated|service_role))*)\b/i.exec(
      code
    )

  let out = statement
  if (roleMatch) {
    const roles = roleMatch[1]
      .split(",")
      .map((role) => role.trim().toLowerCase())
    const escaped = roleMatch[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    out = out.replace(new RegExp(`\\s*${escaped}`, "i"), "")

    if (
      roles.includes("service_role") &&
      !roles.includes("authenticated") &&
      !roles.includes("anon")
    ) {
      out = wrapPolicyExpr(out, "using")
      out = wrapPolicyExpr(out, "with check")
      out = out.replaceAll(
        "public.app_current_actor() = 'user'",
        "public.app_current_actor() = 'service'"
      )
    } else if (roles.includes("authenticated") && !roles.includes("anon")) {
      out = wrapPolicyExpr(out, "using")
      out = wrapPolicyExpr(out, "with check")
    }
  }

  return out
}

/**
 * Bangladesh-only defaults: the source carried USD currency defaults/fallbacks
 * and UTC store timezones from the pre-launch catalogue. Rewrite the DDL
 * statements before replay so the introspected catalog emits BDT/Asia/Dhaka.
 *
 * Historical plan_prices seed rows stay USD on purpose: the source BDT migration
 * retires them by currency and the dump filters them out, so flipping them
 * would resurrect the old figures as duplicate BDT rows.
 */
function applyBangladeshDefaults(statement: string): string {
  const code = leadingCode(statement).trim().toLowerCase()
  let out = statement

  if (code.startsWith("create table")) {
    out = out.replace(
      /(\bcurrency\s+text\s+(?:not\s+null\s+)?default\s+)'USD'/gi,
      "$1'BDT'"
    )
    if (/create\s+table\s+(?:public\.)?stores\b/i.test(code)) {
      out = out.replace(
        /(\btimezone\s+text\s+(?:not\s+null\s+)?default\s+)'UTC'/gi,
        "$1'Asia/Dhaka'"
      )
    }
    return out
  }

  if (/^create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?/i.test(code)) {
    out = out.replace(/'USD'/g, "'BDT'")
    out = out.replace(
      /(\bstore_timezone\s+text\s+(?:default\s+))'UTC'/gi,
      "$1'Asia/Dhaka'"
    )
    return out
  }

  if (/^insert\s+into\s+(?:public\.)?marketplace_prices\b/i.test(code)) {
    out = out.replace(/'USD'/g, "'BDT'")
    return out
  }

  return out
}

/**
 * Byte-scale usage limits and counters must not be int4.
 *
 * The source migration casts plan entitlement values to `integer` and stores
 * them in `integer` columns. That is fine for counts but overflows for
 * `storage.bytes`: Premium's 50 GB is 53,687,091,200, well past int4's
 * 2,147,483,647, so `initialize_workspace_entitlements(workspace, 'PREMIUM')`
 * fails outright. The Neon schema fixes this in `0005_usage_bigint.sql`
 * (needed for databases that already applied the earlier migration); the
 * generator applies the same change to the baseline so a fresh database is
 * correct from the start and the two paths cannot drift.
 */
function applyBigintUsageFix(statement: string): string {
  const code = leadingCode(statement).trim().toLowerCase()

  if (/^create\s+table\s+(?:public\.)?usage_counters\b/.test(code)) {
    return statement
      .replace(/\bhard_limit\s+integer\b/i, "hard_limit bigint")
      .replace(/\bused\s+integer\b/i, "used bigint")
      .replace(/\breserved\s+integer\b/i, "reserved bigint")
  }

  if (/^create\s+table\s+(?:public\.)?usage_reservations\b/.test(code)) {
    return statement.replace(/\bamount\s+integer\b/i, "amount bigint")
  }

  // The source drops the old 4-argument overload before adding the 5-argument
  // one. Its signature names `integer`, so after the bigint change it would
  // leave the bigint 4-argument overload behind as an ambiguous twin.
  if (
    /^drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?reserve_usage\b/.test(
      code
    )
  ) {
    return statement.replace(/\binteger\b/gi, "bigint")
  }

  const fn = /^create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z_][a-z0-9_]*)\b/.exec(
    code
  )?.[1]

  switch (fn) {
    case "initialize_workspace_entitlements":
    case "ensure_usage_period":
      return statement.replace(/\(pe\.value\)::integer\b/g, "(pe.value)::bigint")

    case "get_limit":
      return statement
        .replace(/\breturns\s+integer\b/i, "returns bigint")
        .replace(
          /\(entitlement\.value\)::integer\b/g,
          "(entitlement.value)::bigint"
        )

    case "get_usage":
      return statement
        .replace(
          /returns\s+table\s*\(\s*used\s+integer\s*,\s*reserved\s+integer\s*,\s*hard_limit\s+integer\s*,\s*remaining\s+integer\s*,/i,
          "returns table (used bigint, reserved bigint, hard_limit bigint, remaining bigint,"
        )
        .replace(
          /\(entitlement\.value\)::integer\b/g,
          "(entitlement.value)::bigint"
        )

    case "limit_value_of":
      return statement
        .replace(/\breturns\s+integer\b/i, "returns bigint")
        .replace(/\(raw\)::integer\b/g, "(raw)::bigint")

    case "reserve_usage":
      return statement.replace(/\bamount\s+integer\b/i, "amount bigint")

    case "refresh_workspace_limits":
      return statement.replace(
        /^    -- Counters hold an integer[\s\S]*?^    end if;\n/m,
        [
          "    -- Counters hold a bigint (migration 0005), so byte-scale limits such",
          "    -- as storage.bytes (50 GB on Premium) fit and propagate normally.",
          "    if jsonb_typeof(effective) = 'number' then",
          "      if (effective)::numeric > 9223372036854775807",
          "         or (effective)::numeric < -9223372036854775808 then",
          "        continue;",
          "      end if;",
          "    end if;",
          "",
        ].join("\n")
      )

    default:
      return statement
  }
}

function transformStatement(statement: string): string | null {
  const code = leadingCode(statement).trim()
  const lower = code.toLowerCase()

  if (lower.startsWith("grant ") || lower.startsWith("revoke ")) return null
  if (lower.startsWith("create policy")) {
    return transformPolicy(replaceSupabaseRefs(statement))
  }
  if (lower.startsWith("create trigger") && /\bon\s+auth\.users\b/.test(lower)) {
    return null
  }
  if (
    lower.startsWith("create or replace function public.handle_new_user")
  ) {
    return null
  }
  if (lower.startsWith("insert into storage.buckets")) return null
  if (lower.startsWith("update storage.buckets")) return null
  if (
    lower.startsWith("drop policy") &&
    /\bon\s+storage\.objects\b/.test(lower)
  ) {
    return null
  }
  if (lower.startsWith("do $$") && /storage\.objects/.test(code)) return null

  const out = applyBigintUsageFix(
    applyBangladeshDefaults(replaceSupabaseRefs(statement))
  )
  if (/\bauth\.(uid|role|jwt|users)\b/.test(out)) {
    throw new Error(`Untransformed auth reference in: ${code.slice(0, 120)}`)
  }
  return out
}

// ---------------------------------------------------------------------------
// Final-state introspection -> DDL
// ---------------------------------------------------------------------------

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

async function build(): Promise<string> {
  const db = new PGlite()
  await db.waitReady

  // Minimal auth_users shape for the profiles FK while replaying source
  // migrations. The real table is created by 0001_auth.sql and is not emitted
  // into the baseline.
  await db.exec(`
    create table public.auth_users (
      id uuid primary key,
      email text not null
    );
  `)

  await db.exec(HELPERS)
  await db.exec("set check_function_bodies = false")

  const files = readdirSync(SOURCE_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    if (SKIP_WHOLE.has(file)) continue
    const raw = readFileSync(join(SOURCE_DIR, file), "utf8")
    const transformed = splitStatements(raw)
      .map(transformStatement)
      .filter((statement): statement is string => statement !== null)
      .join("\n")
    await db.exec(transformed)
  }

  const tables = (
    await db.query<{ relname: string }>(`
      select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relkind = 'r'
        and c.relname <> 'auth_users'
      order by c.relname
    `)
  ).rows.map((row) => row.relname)

  // Service actor gets full access on every table, replacing the implicit
  // bypass the Supabase service role had.
  for (const table of tables) {
    await db.exec(`
      create policy ${quoteIdent(`${table}_service_all`)}
        on public.${quoteIdent(table)}
        for all
        using (public.app_current_actor() = 'service')
        with check (public.app_current_actor() = 'service');
    `)
  }

  // Deparse every object with empty search_path so the emitted SQL is fully
  // schema-qualified and does not depend on the applying session's search_path.
  await db.exec("set search_path = ''")

  const lines: string[] = []

  // --- enums ---------------------------------------------------------------
  const enums = await db.query<{ typname: string; labels: string[] }>(`
    select t.typname,
           array_agg(e.enumlabel order by e.enumsortorder) as labels
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    join pg_enum e on e.enumtypid = t.oid
    where n.nspname = 'public' and t.typtype = 'e'
    group by t.typname
    order by t.typname
  `)

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Enums")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const row of enums.rows) {
    const labels = row.labels.map((label) => quoteLiteral(label)).join(", ")
    lines.push(`create type public.${row.typname} as enum (${labels});`)
  }
  lines.push("")

  // --- tables --------------------------------------------------------------
  const columns = await db.query<{
    relname: string
    attname: string
    typ: string
    notnull: boolean
    default_expr: string | null
    generated: string
  }>(`
    select c.relname,
           a.attname,
           format_type(a.atttypid, a.atttypmod) as typ,
           a.attnotnull as notnull,
           pg_get_expr(ad.adbin, ad.adrelid) as default_expr,
           a.attgenerated as generated
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid
    left join pg_attrdef ad on ad.adrelid = c.oid and ad.adnum = a.attnum
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname <> 'auth_users'
      and a.attnum > 0
      and not a.attisdropped
    order by c.relname, a.attnum
  `)

  const columnsByTable = new Map<
    string,
    Array<{
      name: string
      typ: string
      notnull: boolean
      defaultExpr: string | null
      generated: string
    }>
  >()

  for (const row of columns.rows) {
    const list = columnsByTable.get(row.relname) ?? []
    list.push({
      name: row.attname,
      typ: row.typ,
      notnull: row.notnull,
      defaultExpr: row.default_expr,
      generated: row.generated,
    })
    columnsByTable.set(row.relname, list)
  }

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Tables")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const table of tables) {
    const cols = columnsByTable.get(table) ?? []
    lines.push(`create table public.${quoteIdent(table)} (`)
    lines.push(
      cols
        .map((col) => {
          let def = `  ${quoteIdent(col.name)} ${col.typ}`
          if (col.generated) def += ` generated always as (${col.defaultExpr}) stored`
          else if (col.defaultExpr !== null) def += ` default ${col.defaultExpr}`
          if (col.notnull) def += " not null"
          return def
        })
        .join(",\n")
    )
    lines.push(");")
    lines.push("")
  }

  // --- constraints ---------------------------------------------------------
  const constraints = await db.query<{
    relname: string
    conname: string
    contype: string
    condef: string
  }>(`
    select c.relname,
           con.conname,
           con.contype,
           pg_get_constraintdef(con.oid) as condef
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname <> 'auth_users'
      and con.contype in ('p', 'u', 'c', 'x', 'f')
    order by case con.contype when 'p' then 0 when 'u' then 1 when 'c' then 2 when 'x' then 3 else 4 end,
             c.relname,
             con.conname
  `)

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Constraints")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const row of constraints.rows) {
    lines.push(
      `alter table public.${quoteIdent(row.relname)} add constraint ${quoteIdent(row.conname)} ${row.condef};`
    )
  }
  lines.push("")

  // --- indexes -------------------------------------------------------------
  const indexes = await db.query<{
    relname: string
    indexname: string
    indexdef: string
  }>(`
    select c.relname, ic.relname as indexname, pg_get_indexdef(i.indexrelid) as indexdef
    from pg_index i
    join pg_class c on c.oid = i.indrelid
    join pg_class ic on ic.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname <> 'auth_users'
      and not exists (
        select 1 from pg_constraint con where con.conindid = i.indexrelid
      )
    order by c.relname, ic.relname
  `)

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Indexes")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const row of indexes.rows) {
    lines.push(`${row.indexdef};`)
  }
  lines.push("")

  // --- functions -----------------------------------------------------------
  const functions = await db.query<{ proname: string; args: string; def: string }>(`
    select p.proname,
           pg_get_function_identity_arguments(p.oid) as args,
           pg_get_functiondef(p.oid) as def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind in ('f', 'p')
    order by p.proname, args
  `)

  const helperSet = new Set(HELPER_NAMES)
  const helperDefs = HELPER_NAMES.flatMap((name) =>
    functions.rows.filter((row) => row.proname === name)
  )
  const otherDefs = functions.rows.filter((row) => !helperSet.has(row.proname))

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Functions")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  lines.push("-- Bodies are validated after all functions exist (they call each other).")
  lines.push("set check_function_bodies = false;")
  lines.push("")
  for (const row of helperDefs) {
    lines.push(`${row.def.trimEnd()};`)
    lines.push("")
  }
  for (const row of otherDefs) {
    lines.push(`${row.def.trimEnd()};`)
    lines.push("")
  }
  lines.push("set check_function_bodies = true;")
  lines.push("")

  // --- triggers ------------------------------------------------------------
  const triggers = await db.query<{ relname: string; name: string; def: string }>(`
    select c.relname, t.tgname as name, pg_get_triggerdef(t.oid) as def
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname <> 'auth_users'
      and not t.tgisinternal
    order by c.relname, t.tgname
  `)

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Triggers")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const row of triggers.rows) {
    lines.push(`${row.def};`)
  }
  lines.push("")

  // --- row level security --------------------------------------------------
  const rls = await db.query<{
    relname: string
    enabled: boolean
    forced: boolean
  }>(`
    select c.relname, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname <> 'auth_users'
      and c.relrowsecurity
    order by c.relname
  `)

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Row Level Security")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const row of rls.rows) {
    lines.push(`alter table public.${quoteIdent(row.relname)} enable row level security;`)
    if (row.forced) {
      lines.push(`alter table public.${quoteIdent(row.relname)} force row level security;`)
    }
  }
  lines.push("")

  // --- policies ------------------------------------------------------------
  const policies = await db.query<{
    relname: string
    polname: string
    permissive: boolean
    cmd: string
    qual: string | null
    with_check: string | null
  }>(`
    select c.relname,
           p.polname,
           p.polpermissive as permissive,
           p.polcmd as cmd,
           pg_get_expr(p.polqual, p.polrelid) as qual,
           pg_get_expr(p.polwithcheck, p.polrelid) as with_check
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname <> 'auth_users'
    order by c.relname, p.polname
  `)

  const cmdFor: Record<string, string> = {
    r: "select",
    a: "insert",
    w: "update",
    d: "delete",
    "*": "all",
  }

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Policies")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")
  for (const row of policies.rows) {
    const parts = [
      `create policy ${quoteIdent(row.polname)} on public.${quoteIdent(row.relname)}`,
      row.permissive ? "" : "as restrictive",
      `for ${cmdFor[row.cmd]}`,
    ].filter(Boolean)
    let statement = parts.join(" ")
    if (row.qual !== null) statement += ` using (${row.qual})`
    if (row.with_check !== null) statement += ` with check (${row.with_check})`
    lines.push(`${statement};`)
  }
  lines.push("")

  // --- seed data -----------------------------------------------------------
  // FK-safe order: tables with no inbound FK before their dependents.
  const dataTables = [
    "feature_definitions",
    "plans",
    "plan_versions",
    "plan_prices",
    "plan_entitlements",
    "marketplace_items",
    "marketplace_variants",
    "marketplace_prices",
    "report_checkpoints",
  ]

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Reference / seed data")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")

  for (const table of dataTables) {
    const allCols = columnsByTable.get(table)
    if (!allCols) continue
    const cols = allCols.filter((col) => !col.generated)
    const colNames = cols.map((col) => quoteIdent(col.name))
    const selectList = cols
      .map((col) => `quote_nullable(${quoteIdent(col.name)}::text)`)
      .join(" || ', ' || ")
    const where = table === "plan_prices" ? "where currency <> 'USD'" : ""
    const orderBy = cols.map((col) => quoteIdent(col.name)).join(", ")
    const rows = await db.query<{ vals: string }>(
      `select ${selectList} as vals from public.${quoteIdent(table)} ${where} order by ${orderBy}`
    )
    for (const row of rows.rows) {
      lines.push(
        `insert into public.${quoteIdent(table)} (${colNames.join(", ")}) values (${row.vals});`
      )
    }
    if (rows.rows.length > 0) lines.push("")
  }

  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("-- Seed data note: plan prices are Bangladesh-only (BDT). Standard 2,900 Taka")
  lines.push("-- per month / 27,900 per year; Premium 9,900 per month / 75,900 per year.")
  lines.push("-- Final figures are a product decision for Sir; these are placeholders.")
  lines.push("-- ---------------------------------------------------------------------------")
  lines.push("")

  await db.close()
  return lines.join("\n")
}

async function main(): Promise<void> {
  const ddl = await build()

  const header = `-- Plain-Postgres / Neon baseline schema (Phase C1).
--
-- Adapted from the final state of supabase/migrations/ (84 files -> 57 tables,
-- 37 enums, 148 source functions + 3 GUC helpers, 71 source policies; 199
-- CREATE FUNCTION and 83 CREATE POLICY statements collapsed through their
-- DROP/replace history).
-- Generated by replaying the transformed source migrations in PGlite and
-- dumping the resulting catalog; regenerate with scripts/build-baseline.ts
-- instead of editing by hand.
--
-- Adaptation mapping (legacy source construct -> plain Postgres):
--   auth.users (id) FK ............ public.auth_users(id) from 0001_auth.sql
--   auth.uid() .................... public.app_current_user_id()
--   auth.jwt() ->> 'email' ........ public.app_current_email()
--   auth.role() ................... public.app_current_actor()
--                                   ('anon' checks rewritten to 'public')
--   authenticated-only policies ... guarded with app_current_actor() = 'user'
--   anon, authenticated policies .. left public (storefront catalogue reads)
--   service role full access ...... <table>_service_all policies on every table
--   storage buckets/objects ....... removed (media lives in Cloudflare R2)
--   handle_new_user trigger ....... removed; profile row is created by the app
--                                   (hook: createPgAuthStore.createUser in
--                                   lib/auth/service.ts, same transaction)
--   legacy role grants/revokes .... removed (owner/runtime roles handle grants)
--   role-keyed RLS ................ ENABLE ROW LEVEL SECURITY on all 57 tables
--   currency defaults/fallbacks ... 'BDT' (Bangladesh-only; was 'USD')
--   store timezone defaults ....... 'Asia/Dhaka' (was 'UTC')
--   usage limits/counters ......... bigint (was integer; 50 GB storage.bytes
--                                   overflows int4). Mirrors 0005_usage_bigint.sql.
--
-- Helper functions capture the transaction-local GUCs set by lib/db/tenant.ts
-- (app.user_id, app.workspace_id, app.actor). They use SET LOCAL-safe
-- current_setting(..., true), so a pooled connection cannot leak a claim.
--
-- Note: RLS is enabled (matching the source). FORCE RLS is intentionally not
-- added here because the source's SECURITY DEFINER RPCs run as the migration
-- owner and rely on owner bypass to avoid recursive policy evaluation. The
-- runtime must connect as a non-owner role (or a future migration must add
-- FORCE after helpers are refactored) for policies to bind the app connection.

`

  writeFileSync(OUT_FILE, header + ddl, "utf8")
  console.log(`Wrote ${OUT_FILE}`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
