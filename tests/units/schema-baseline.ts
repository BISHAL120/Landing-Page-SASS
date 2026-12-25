/**
 * Phase C1 baseline schema (db/migrations/0002_baseline.sql).
 *
 * Static - no database, no network. Asserts the generated baseline's invariants:
 * GUC helper SQL shape matching lib/db/tenant.ts, per-table RLS and service
 * policy presence, tenant-scoped table coverage with justifications, no legacy
 * Supabase/role references, auth_users FK mapping, and BDT-only seed prices.
 *
 *   pnpm test:units
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { createChecker } from "../helpers/env.ts"
import { sortMigrationFiles } from "../../lib/db/migrations.ts"

const { check, finish } = createChecker()

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

const migrationFiles = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort()
const baselineFile = migrationFiles.find((name) => /_baseline\.sql$/.test(name))!
const baselineRaw = readFileSync(join(MIGRATIONS_DIR, baselineFile), "utf8")
const authRaw = readFileSync(join(MIGRATIONS_DIR, "0001_auth.sql"), "utf8")
const tenantRaw = readFileSync(join(ROOT, "lib/db/tenant.ts"), "utf8")

// ---------------------------------------------------------------------------
// SQL scanning helpers (comment / string / dollar-quote aware)
// ---------------------------------------------------------------------------

function stripComments(sql: string): string {
  let out = ""
  let i = 0
  const n = sql.length
  while (i < n) {
    const ch = sql[i]
    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2)
      i = nl === -1 ? n : nl + 1
      out += "\n"
      continue
    }
    if (ch === "/" && sql[i + 1] === "*") {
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
      out += ch
      i++
      while (i < n) {
        out += sql[i]
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            out += sql[i + 1]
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
      out += ch
      i++
      while (i < n) {
        out += sql[i]
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            out += sql[i + 1]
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
          out += sql.slice(i)
          break
        }
        const body = sql.slice(i + tag.length, close)
        out += tag + stripComments(body) + tag
        i = close + tag.length
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

function splitCode(sql: string, strings: string[] = []): string {
  const noComments = stripComments(sql)
  let code = ""
  let i = 0
  const n = noComments.length
  while (i < n) {
    const ch = noComments[i]
    if (ch === "'") {
      let value = ""
      i++
      while (i < n) {
        if (noComments[i] === "'") {
          if (noComments[i + 1] === "'") {
            value += "'"
            i += 2
            continue
          }
          i++
          break
        }
        value += noComments[i]
        i++
      }
      strings.push(value)
      code += " '' "
      continue
    }
    if (ch === "$") {
      const rest = noComments.slice(i)
      const match = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
      if (match) {
        const tag = match[0]
        const close = noComments.indexOf(tag, i + tag.length)
        if (close !== -1) {
          const body = noComments.slice(i + tag.length, close)
          code += ` ${splitCode(body, strings)} `
          i = close + tag.length
          continue
        }
      }
    }
    code += ch
    i++
  }
  return code
}

const baselineStrings: string[] = []
const baselineCode = splitCode(baselineRaw, baselineStrings)
// Comment-free SQL with string literals intact: structural parsing needs the
// quoted values (actor guards, defaults, seed inserts).
const baselineNoComments = stripComments(baselineRaw)

// ---------------------------------------------------------------------------
// Migration ordering
// ---------------------------------------------------------------------------

const ordered = sortMigrationFiles(
  migrationFiles.map((name) => ({ name }))
).map((file) => file.name)

check(
  "migration order is auth -> baseline -> auth_user_status",
  ordered.indexOf("0001_auth.sql") === 0 &&
    ordered.indexOf(baselineFile) === 1 &&
    ordered.indexOf("0003_auth_user_status.sql") === 2,
  ordered
)

check(
  "profiles FK references public.auth_users from the auth migration",
  /alter table public\."profiles" add constraint "profiles_id_fkey" foreign key \(id\) references public\.auth_users\(id\) on delete cascade;/i.test(
    baselineCode
  )
)

check(
  "auth migration keeps FORCE RLS on all six auth tables",
  (authRaw.match(/^alter table public\.auth_[a-z_]+ force row level security;/mgi) ?? [])
    .length === 6 &&
    (authRaw.match(/^alter table public\.auth_[a-z_]+ enable row level security;/mgi) ?? [])
      .length === 6
)

// ---------------------------------------------------------------------------
// GUC helpers
// ---------------------------------------------------------------------------

function functionDef(name: string): string {
  const re = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${name}\\(\\)[\\s\\S]*?\\$function\\$;`,
    "i"
  )
  const match = baselineRaw.match(re)
  return match?.[0] ?? ""
}

const helperActor = functionDef("app_current_actor")
const helperUserId = functionDef("app_current_user_id")
const helperEmail = functionDef("app_current_email")

check(
  "app_current_actor reads app.actor with current_setting(..., true), defaults to public, is STABLE with empty search_path",
  helperActor.includes("current_setting('app.actor', true)") &&
    helperActor.includes("coalesce(nullif(") &&
    helperActor.includes("'public'") &&
    /LANGUAGE sql/i.test(helperActor) &&
    /STABLE/i.test(helperActor) &&
    /SET search_path TO ''/i.test(helperActor),
  helperActor
)

check(
  "app_current_user_id reads app.user_id with current_setting(..., true) and casts nullif '' to uuid",
  helperUserId.includes("current_setting('app.user_id', true)") &&
    helperUserId.includes("nullif(") &&
    helperUserId.includes("::uuid") &&
    /STABLE/i.test(helperUserId) &&
    /SET search_path TO ''/i.test(helperUserId),
  helperUserId
)

check(
  "app_current_email resolves the live address from auth_users by current user id",
  helperEmail.includes("lower(a.email)") &&
    helperEmail.includes("from public.auth_users a") &&
    helperEmail.includes("where a.id = public.app_current_user_id()") &&
    /STABLE/i.test(helperEmail) &&
    /SET search_path TO ''/i.test(helperEmail),
  helperEmail
)

check(
  "there is no app_current_role helper (actor vocabulary is used directly)",
  !/create or replace function public\.app_current_role/i.test(baselineCode)
)

const gucReads = [...baselineNoComments.matchAll(/current_setting\('(app\.[a-z_]+)'/gi)].map(
  (match) => match[1]
)
check(
  "transaction-local app.* GUCs are read only in the helper functions",
  JSON.stringify([...gucReads].sort()) ===
    JSON.stringify(["app.actor", "app.user_id"].sort()),
  gucReads
)

check(
  "helper GUC names are the subset of tenant.ts claims the schema uses",
  ["app.user_id", "app.workspace_id", "app.actor"].every((name) =>
    tenantRaw.includes(`"${name}"`)
  ),
  ["app.user_id", "app.workspace_id", "app.actor"]
)

// ---------------------------------------------------------------------------
// Tables, RLS and policies
// ---------------------------------------------------------------------------

const tableBodies = new Map<string, string>()
for (const match of baselineCode.matchAll(
  /create table public\."?([a-z_]+)"? \(([\s\S]*?)\);/gi
)) {
  tableBodies.set(match[1], match[2])
}

const rlsEnabled = new Set(
  [...baselineCode.matchAll(/alter table public\."?([a-z_]+)"? enable row level security/gi)].map(
    (match) => match[1]
  )
)

const policies: Array<{ table: string; name: string; body: string }> = []
for (const match of baselineNoComments.matchAll(
  /create policy "([a-z_]+)" on public\."?([a-z_]+)"?([^;]*);/gi
)) {
  policies.push({
    name: match[1],
    table: match[2],
    body: match[3],
  })
}

check("baseline defines 57 tables", tableBodies.size === 57, tableBodies.size)

const tablesLackingRls = [...tableBodies.keys()].filter((table) => !rlsEnabled.has(table))
check(
  "every baseline table has RLS enabled (no table lacking RLS)",
  rlsEnabled.size === 57 && tablesLackingRls.length === 0,
  { enabled: rlsEnabled.size, lacking: tablesLackingRls }
)
console.log(
  `  note  tables lacking RLS: ${tablesLackingRls.length === 0 ? "none" : tablesLackingRls.join(", ")}`
)

check(
  "baseline does not add FORCE RLS (SECURITY DEFINER RPCs rely on owner bypass)",
  !/force row level security/i.test(baselineRaw)
)

const servicePolicies = policies.filter((policy) => policy.name.endsWith("_service_all"))
const missingServicePolicies = [...tableBodies.keys()].filter(
  (table) => !servicePolicies.some((policy) => policy.table === table)
)
check(
  "every baseline table has a per-table service actor policy",
  servicePolicies.length === 57 && missingServicePolicies.length === 0,
  missingServicePolicies
)

check(
  "service policies use app_current_actor() = 'service' for using and with check",
  servicePolicies.every(
    (policy) =>
      /using \(\s*\(?public\.app_current_actor\(\) = 'service'::text\)?\s*\)/i.test(
        policy.body
      ) &&
      /with check \(\s*\(?public\.app_current_actor\(\) = 'service'::text\)?\s*\)/i.test(
        policy.body
      )
  )
)

const adaptedPolicies = policies.filter((policy) => !policy.name.endsWith("_service_all"))
const userGuardedPolicies = adaptedPolicies.filter((policy) =>
  /public\.app_current_actor\(\) = 'user'::text/.test(policy.body)
)
const publicPolicies = adaptedPolicies.filter(
  (policy) => !/public\.app_current_actor\(\)/.test(policy.body)
)

check(
  "baseline has 128 policies: 71 adapted plus 57 service",
  policies.length === 128 && adaptedPolicies.length === 71 && servicePolicies.length === 57,
  { total: policies.length, adapted: adaptedPolicies.length }
)

check(
  "63 authenticated-derived policies carry the user actor guard and 8 catalogue policies stay public",
  userGuardedPolicies.length === 63 &&
    publicPolicies.length === 8 &&
    publicPolicies.every((policy) =>
      [
        "plans",
        "plan_versions",
        "plan_prices",
        "feature_definitions",
        "plan_entitlements",
        "marketplace_items",
        "marketplace_variants",
        "marketplace_prices",
      ].includes(policy.table)
    ),
  { guarded: userGuardedPolicies.length, public: publicPolicies.length }
)

const workspaceTables = [...tableBodies.entries()]
  .filter(([, body]) => /"workspace_id"/.test(body))
  .map(([table]) => table)

// Tables with a workspace_id but deliberately no direct-user policy: writes and
// reads happen through SECURITY DEFINER RPCs / jobs running as the service
// actor, so exposing a select policy would widen the original intent.
const JUSTIFIED_SERVICE_ONLY_WORKSPACE_TABLES: Record<string, string> = {
  conversion_events: "written by storefront RPC and read by conversions RPCs",
  marketplace_purchases: "operator/platform records via service actor and admin RPCs",
  payment_events: "webhook dedup ledger, service actor only",
  platform_payment_attempts: "platform billing ledger, service actor only",
  platform_payment_events: "platform billing webhook ledger, service actor only",
  storefront_events: "analytics event sink written by storefront RPC, read via reporting RPCs",
  subscription_invoices: "billing ledger read via workspace_invoices RPC, never direct",
  tenant_databases: "control-plane provisioning registry, service actor only",
  tenant_operations: "control-plane operation queue, service actor only",
  tenant_outbox_events: "outbox queue claimed and settled by workers",
}

const lackingTenantPolicy = workspaceTables.filter(
  (table) => !adaptedPolicies.some((policy) => policy.table === table)
)
const unjustified = lackingTenantPolicy.filter(
  (table) => !(table in JUSTIFIED_SERVICE_ONLY_WORKSPACE_TABLES)
)

check(
  "every tenant-scoped (workspace_id) table has a user/admin policy or a documented service-only justification",
  workspaceTables.length === 41 && unjustified.length === 0,
  { workspaceTables: workspaceTables.length, unjustified }
)
console.log(
  `  note  workspace_id tables without direct-user policies (justified): ${
    lackingTenantPolicy
      .map((table) => `${table} (${JUSTIFIED_SERVICE_ONLY_WORKSPACE_TABLES[table]})`)
      .join("; ") || "none"
  }`
)

const noWorkspaceTables = [...tableBodies.keys()].filter(
  (table) => !workspaceTables.includes(table)
)
const referenceTables = noWorkspaceTables.filter((table) =>
  [
    "feature_definitions",
    "plans",
    "plan_versions",
    "plan_prices",
    "plan_entitlements",
    "marketplace_items",
    "marketplace_variants",
    "marketplace_prices",
  ].includes(table)
)
const justifiedNoWorkspace = new Set([
  "auth_attempts",
  "platform_admins",
  "platform_alerts",
  "platform_audit_log",
  "profiles",
  "report_checkpoints",
  "report_payment_provider_daily",
  "workspaces",
])
check(
  "tables without workspace_id are catalogue reference data, user/platform-scoped, or justified service-only ledgers",
  referenceTables.length === 8 &&
    noWorkspaceTables.every(
      (table) => referenceTables.includes(table) || justifiedNoWorkspace.has(table)
    ),
  noWorkspaceTables
)

// ---------------------------------------------------------------------------
// No Supabase-isms
// ---------------------------------------------------------------------------

const forbiddenCode: Array<[string, RegExp]> = [
  ["auth.uid()", /auth\.uid\s*\(/i],
  ["auth.jwt()", /auth\.jwt\s*\(/i],
  ["auth.role()", /auth\.role\s*\(/i],
  ["auth.users", /auth\.users\b/i],
  ["auth.* schema", /\bauth\./i],
  ["storage.* schema", /\bstorage\./i],
  ["anon role", /\banon\b/i],
  ["authenticated role", /\bauthenticated\b/i],
  ["service_role", /\bservice_role\b/i],
  ["supabase", /supabase/i],
  ["GRANT statement", /^\s*grant\b/im],
  ["REVOKE statement", /^\s*revoke\b/im],
]

for (const [label, pattern] of forbiddenCode) {
  const hits = baselineCode.match(new RegExp(pattern.source, `${pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`}`))
  check(
    `baseline executable SQL has zero ${label} references`,
    hits === null,
    hits?.slice(0, 5)
  )
}

const badStrings = baselineStrings.filter(
  (value) =>
    /(auth\.(?:uid|jwt|role|users)|storage\.(?!bytes\b)|service_role|supabase)/i.test(value) &&
    value !== "storage.bytes" &&
    value !== "Not authenticated"
)
check(
  "baseline string literals contain no legacy references beyond the 'storage.bytes' feature key and messages",
  badStrings.length === 0,
  [...new Set(badStrings)]
)

const badRoleStrings = baselineStrings.filter(
  (value) =>
    /\b(anon|authenticated|service_role)\b/i.test(value) &&
    value !== "Not authenticated" &&
    value !== "storage.bytes"
)
check(
  "baseline string literals contain no legacy role identifiers",
  badRoleStrings.length === 0,
  [...new Set(badRoleStrings)]
)

check(
  "handle_new_user trigger/function is removed from baseline",
  !/handle_new_user/i.test(baselineCode) && !/on public\.auth_users/i.test(baselineCode)
)

check(
  "baseline header documents the adaptation mapping (comments allowlisted)",
  /Adaptation mapping/i.test(baselineRaw) &&
    /app_current_user_id\(\)/i.test(baselineRaw) &&
    /storage/i.test(baselineRaw)
)

// ---------------------------------------------------------------------------
// Seed data (Bangladesh-only placeholders)
// ---------------------------------------------------------------------------

const planPriceInserts = [...baselineNoComments.matchAll(
  /insert into public\."plan_prices" \(([^)]*)\) values \(([^;]*)\);/gi
)].map((match) => match[2])

check(
  "baseline seeds 6 active BDT-only plan price rows and no USD rows",
  planPriceInserts.length === 6 &&
    planPriceInserts.every((row) => row.includes("'BDT'")) &&
    planPriceInserts.every((row) => !row.includes("'USD'")) &&
    !/'USD'/.test(
      planPriceInserts.join(" ")
    ),
  planPriceInserts
)

check(
  "seed prices keep the BDT placeholders: Standard 2,900 / Premium 9,900 monthly, 27,900 / 75,900 yearly",
  planPriceInserts.some((row) => row.includes("'290000'")) &&
    planPriceInserts.some((row) => row.includes("'990000'")) &&
    planPriceInserts.some((row) => row.includes("'2790000'")) &&
    planPriceInserts.some((row) => row.includes("'7590000'")),
  planPriceInserts
)

const currencyDefaults = [
  ...baselineNoComments.matchAll(/"currency" text default '([^']+)'::text not null/g),
].map((match) => match[1])

check(
  "all 5 currency column defaults are BDT in the baseline",
  currencyDefaults.length === 5 &&
    currencyDefaults.every((value) => value === "BDT"),
  currencyDefaults
)

check(
  "baseline executable SQL has zero 'USD' currency defaults/fallbacks (comments allowlisted)",
  !/'USD'/i.test(baselineNoComments)
)

check(
  "stores.timezone and create_store default to Asia/Dhaka",
  /create table public\."stores"[\s\S]*?"timezone" text default 'Asia\/Dhaka'::text not null/i.test(
    baselineNoComments
  ) &&
    /store_timezone text DEFAULT 'Asia\/Dhaka'::text/i.test(baselineNoComments)
)

check(
  "baseline seed comment flags the BDT figures as placeholders for Sir",
  /placeholders/i.test(baselineRaw) && /Final figures/i.test(baselineRaw)
)

finish("schema-baseline")
