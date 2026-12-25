/**
 * Static verification of db/migrations/0002_baseline.sql against the source
 * supabase/migrations/ final state and the application's call sites.
 *
 * No database and no network. Checks:
 *   1. Every table and function in the source final state exists in the
 *      baseline, with DROP / removed-trigger reconciliation reported.
 *   2. Baseline executable SQL contains no legacy Supabase references (auth.*,
 *      storage.*, anon/authenticated/service_role, supabase) and no
 *      grant/revoke role statements.
 *   3. Every .rpc('name') in app/lib has a matching function definition.
 *   4. Every .from('table') in app/lib has a matching table.
 *
 *   pnpm check:schema
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const SOURCE_DIR = join(ROOT, "supabase/migrations")
const MIGRATIONS_DIR = join(ROOT, "db/migrations")
const APP_DIRS = ["app", "lib"]

let failures = 0

function fail(message: string): void {
  failures += 1
  console.error(`FAIL  ${message}`)
}

function ok(message: string): void {
  console.log(`ok    ${message}`)
}

// ---------------------------------------------------------------------------
// SQL scanning helpers (comment / string / dollar-quote aware)
// ---------------------------------------------------------------------------

/** Removes comments but keeps strings and dollar-quoted bodies intact. */
function stripCommentsKeepCode(sql: string): string {
  let out = ""
  let i = 0
  const n = sql.length
  while (i < n) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i + 2)
      i = nl === -1 ? n : nl + 1
      out += "\n"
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
        // Dollar-quoted function bodies are still SQL: strip comments inside.
        out += tag + stripCommentsKeepCode(body) + tag
        i = close + tag.length
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

type SqlCode = {
  /** Code with comments and string literals blanked out. */
  code: string
  /** All string literal contents, in order. */
  strings: string[]
}

/** Splits SQL into code (comments and literals removed) and string contents. */
function splitSqlCode(sql: string): SqlCode {
  const noComments = stripCommentsKeepCode(sql)
  let code = ""
  const strings: string[] = []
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
          const nested = splitSqlCode(body)
          code += ` ${nested.code} `
          strings.push(...nested.strings)
          i = close + tag.length
          continue
        }
      }
    }
    code += ch
    i++
  }
  return { code, strings }
}

// ---------------------------------------------------------------------------
// Source final-state parser
// ---------------------------------------------------------------------------

type SourceState = {
  tables: Set<string>
  functions: Set<string>
  enums: Set<string>
  policies: Set<string>
  functionCreateStatements: number
  functionDropStatements: number
  policyCreateStatements: number
  policyDropStatements: number
  renames: number
  distinctCreatedFunctions: Set<string>
  droppedFunctionNames: Set<string>
  removedFunctions: Set<string>
}

function parseSourceMigrations(): SourceState {
  const tables = new Set<string>()
  const functions = new Set<string>()
  const enums = new Set<string>()
  const policies = new Set<string>()
  const distinctCreatedFunctions = new Set<string>()
  const droppedFunctionNames = new Set<string>()
  const removedFunctions = new Set<string>()
  let functionCreateStatements = 0
  let functionDropStatements = 0
  let policyCreateStatements = 0
  let policyDropStatements = 0
  let renames = 0

  const files = readdirSync(SOURCE_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  const tableRe =
    /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  const enumRe =
    /create\s+type\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)\s+as\s+enum/gi
  const fnCreateRe =
    /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  const fnDropRe =
    /drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  const policyCreateRe =
    /create\s+policy\s+("?[a-z_][a-z0-9_]*"?)\s+on\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  const policyDropRe =
    /drop\s+policy\s+(?:if\s+exists\s+)?("?[a-z_][a-z0-9_]*"?)\s+on\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  const renameRe =
    /alter\s+table\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)\s+rename\s+to\s+("?[a-z_][a-z0-9_]*"?)/gi

  for (const file of files) {
    const raw = readFileSync(join(SOURCE_DIR, file), "utf8")
    const code = splitSqlCode(raw).code

    type Event =
      | { index: number; kind: "create-fn"; name: string }
      | { index: number; kind: "drop-fn"; name: string }
      | { index: number; kind: "create-policy"; key: string }
      | { index: number; kind: "drop-policy"; key: string }

    const events: Event[] = []
    let match: RegExpExecArray | null

    while ((match = tableRe.exec(code))) {
      tables.add(match[1].replaceAll('"', ""))
    }
    while ((match = enumRe.exec(code))) {
      enums.add(match[1].replaceAll('"', ""))
    }
    while ((match = renameRe.exec(code))) {
      renames += 1
      tables.add(match[2].replaceAll('"', ""))
    }

    fnCreateRe.lastIndex = 0
    while ((match = fnCreateRe.exec(code))) {
      functionCreateStatements += 1
      const name = match[1].replaceAll('"', "")
      distinctCreatedFunctions.add(name)
      events.push({ index: match.index, kind: "create-fn", name })
    }
    fnDropRe.lastIndex = 0
    while ((match = fnDropRe.exec(code))) {
      functionDropStatements += 1
      const name = match[1].replaceAll('"', "")
      droppedFunctionNames.add(name)
      events.push({ index: match.index, kind: "drop-fn", name })
    }
    policyCreateRe.lastIndex = 0
    while ((match = policyCreateRe.exec(code))) {
      policyCreateStatements += 1
      const key = `${match[2].replaceAll('"', "")}.${match[1].replaceAll('"', "")}`
      events.push({ index: match.index, kind: "create-policy", key })
    }
    policyDropRe.lastIndex = 0
    while ((match = policyDropRe.exec(code))) {
      policyDropStatements += 1
      const key = `${match[2].replaceAll('"', "")}.${match[1].replaceAll('"', "")}`
      events.push({ index: match.index, kind: "drop-policy", key })
    }

    events.sort((a, b) => a.index - b.index)
    for (const event of events) {
      if (event.kind === "create-fn") {
        functions.add(event.name)
      } else if (event.kind === "drop-fn") {
        functions.delete(event.name)
        removedFunctions.add(event.name)
      } else if (event.kind === "create-policy") {
        policies.add(event.key)
      } else {
        policies.delete(event.key)
      }
    }
  }

  // Report names that were dropped and never recreated (they are not part of
  // the final state), versus those dropped and re-added with a new signature.
  for (const name of [...removedFunctions]) {
    if (functions.has(name)) removedFunctions.delete(name)
  }

  return {
    tables,
    functions,
    enums,
    policies,
    functionCreateStatements,
    functionDropStatements,
    policyCreateStatements,
    policyDropStatements,
    renames,
    distinctCreatedFunctions,
    droppedFunctionNames,
    removedFunctions,
  }
}

function parseBaseline(): {
  raw: string
  tables: Set<string>
  functions: Set<string>
  enums: Set<string>
  policies: Map<string, string[]>
} {
  const baselineFile = readdirSync(MIGRATIONS_DIR).find((name) =>
    /_baseline\.sql$/.test(name)
  )
  if (!baselineFile) {
    throw new Error("No *_baseline.sql migration found in db/migrations")
  }
  const raw = readFileSync(join(MIGRATIONS_DIR, baselineFile), "utf8")
  const code = splitSqlCode(raw).code

  const tables = new Set<string>()
  const functions = new Set<string>()
  const enums = new Set<string>()
  const policies = new Map<string, string[]>()

  let match: RegExpExecArray | null
  const tableRe = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  while ((match = tableRe.exec(code))) {
    tables.add(match[1].replaceAll('"', ""))
  }
  const fnRe = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  while ((match = fnRe.exec(code))) {
    functions.add(match[1].replaceAll('"', ""))
  }
  const enumRe = /create\s+type\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)\s+as\s+enum/gi
  while ((match = enumRe.exec(code))) {
    enums.add(match[1].replaceAll('"', ""))
  }
  const policyRe =
    /create\s+policy\s+("?[a-z_][a-z0-9_]*"?)\s+on\s+(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
  while ((match = policyRe.exec(code))) {
    const name = match[1].replaceAll('"', "")
    const table = match[2].replaceAll('"', "")
    const list = policies.get(table) ?? []
    list.push(name)
    policies.set(table, list)
  }

  return { raw, tables, functions, enums, policies }
}

// ---------------------------------------------------------------------------
// App/lib call-site extraction
// ---------------------------------------------------------------------------

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (["node_modules", ".next", ".git"].includes(entry.name)) continue
      walk(path, files)
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(path)
    }
  }
  return files
}

function collectCallSites(): { rpcNames: Set<string>; tables: Set<string> } {
  const rpcNames = new Set<string>()
  const tables = new Set<string>()
  const rpcRe = /\.rpc\(\s*['"]([a-z_][a-z0-9_]*)['"]/g
  const fromRe = /\.from\(\s*['"]([a-z_][a-z0-9_]*)['"]/g

  for (const dir of APP_DIRS) {
    const base = join(ROOT, dir)
    for (const file of walk(base)) {
      const text = readFileSync(file, "utf8")
      let match: RegExpExecArray | null
      while ((match = rpcRe.exec(text))) rpcNames.add(match[1])
      while ((match = fromRe.exec(text))) tables.add(match[1])
    }
  }

  return { rpcNames, tables }
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function main(): void {
  const source = parseSourceMigrations()
  const baseline = parseBaseline()
  const baselineFile = readdirSync(MIGRATIONS_DIR).find((name) =>
    /_baseline\.sql$/.test(name)
  )!

  // --- 1. reconciliation ---------------------------------------------------
  const missingTables = [...source.tables].filter((table) => !baseline.tables.has(table))
  const extraTables = [...baseline.tables].filter((table) => !source.tables.has(table))

  // handle_new_user is the one source function intentionally not carried over:
  // it ran as a trigger on auth.users and is replaced by the app register flow.
  const INTENTIONAL_FUNCTION_EXCLUSIONS = new Set(["handle_new_user"])
  const missingFunctions = [...source.functions].filter(
    (name) => !baseline.functions.has(name) && !INTENTIONAL_FUNCTION_EXCLUSIONS.has(name)
  )
  const baselineOnlyFunctions = [...baseline.functions].filter(
    (name) => !source.functions.has(name)
  )

  if (missingTables.length > 0) {
    fail(`baseline is missing source tables: ${missingTables.join(", ")}`)
  } else {
    ok(`all ${source.tables.size} source tables exist in ${baselineFile}`)
  }

  if (extraTables.length > 0) {
    fail(`baseline has tables not in source: ${extraTables.join(", ")}`)
  } else {
    ok("no extra tables in baseline")
  }

  if (missingFunctions.length > 0) {
    fail(`baseline is missing source functions: ${missingFunctions.join(", ")}`)
  } else {
    ok(
      `all ${source.functions.size - INTENTIONAL_FUNCTION_EXCLUSIONS.size} applicable source functions exist in ${baselineFile}`
    )
  }

  const sourcePoliciesMissing = [...source.policies].filter((key) => {
    const [table, name] = key.split(".")
    return !(baseline.policies.get(table) ?? []).includes(name)
  })
  if (sourcePoliciesMissing.length > 0) {
    fail(`baseline is missing source policies: ${sourcePoliciesMissing.join(", ")}`)
  } else {
    ok(`all ${source.policies.size} source policies exist in ${baselineFile}`)
  }

  const baselineExtraPolicies = [...baseline.policies.entries()]
    .flatMap(([table, names]) => names.map((name) => `${table}.${name}`))
    .filter((key) => !source.policies.has(key))
  const unexpectedExtraPolicies = baselineExtraPolicies.filter(
    (key) => !/_service_all$/.test(key)
  )
  if (unexpectedExtraPolicies.length > 0) {
    fail(`unexpected baseline-only policies: ${unexpectedExtraPolicies.join(", ")}`)
  } else {
    ok(
      `${baselineExtraPolicies.length} baseline-only policies are the per-table service actor policies`
    )
  }

  const sourceEnums = [...source.enums].sort()
  const missingEnums = sourceEnums.filter((name) => !baseline.enums.has(name))
  if (missingEnums.length > 0) {
    fail(`baseline is missing source enums: ${missingEnums.join(", ")}`)
  } else {
    ok(`all ${source.enums.size} source enums exist in ${baselineFile}`)
  }

  console.log(
    `note  reconciliation: tables ${source.tables.size} source -> ${baseline.tables.size} baseline (${source.renames} ALTER RENAME); ` +
      `functions ${source.functionCreateStatements} CREATE statements / ${source.functionDropStatements} DROP statements, ` +
      `${source.distinctCreatedFunctions.size} distinct created, ${source.functions.size} final; ` +
      `dropped and not recreated: ${[...source.removedFunctions].sort().join(", ") || "none"}; ` +
      `dropped and recreated with new signature: ${[...new Set([...source.droppedFunctionNames].filter((n) => source.functions.has(n)))].sort().join(", ") || "none"}; ` +
      `intentionally excluded: handle_new_user (auth.users trigger replaced by app register flow); ` +
      `baseline-only: ${[...baselineOnlyFunctions].sort().join(", ") || "none"} (GUC helpers)`
  )
  console.log(
    `note  reconciliation: policies ${source.policyCreateStatements} CREATE / ${source.policyDropStatements} DROP, ` +
      `${source.policies.size} final after drops (Storage policies removed), ${baselineExtraPolicies.length} added service policies; ` +
      `enums ${source.enums.size} source -> ${baseline.enums.size} baseline`
  )

  // --- 2. no Supabase-isms in executable SQL -------------------------------
  const { code, strings } = splitSqlCode(baseline.raw)

  const codeForbidden: Array<[string, RegExp]> = [
    ["auth.uid()", /auth\.uid\s*\(/i],
    ["auth.jwt()", /auth\.jwt\s*\(/i],
    ["auth.role()", /auth\.role\s*\(/i],
    ["auth.users", /auth\.users\b/i],
    ["auth schema", /\bauth\./i],
    ["storage schema", /\bstorage\./i],
    ["service_role", /\bservice_role\b/i],
    ["anon role", /\banon\b/i],
    ["authenticated role", /\bauthenticated\b/i],
    ["supabase", /supabase/i],
    ["grant statement", /^\s*grant\b/im],
    ["revoke statement", /^\s*revoke\b/im],
  ]

  let forbiddenHits = 0
  for (const [label, re] of codeForbidden) {
    const matches = code.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))
    if (matches) {
      forbiddenHits += matches.length
      fail(`baseline executable SQL contains ${label} (${matches.length})`)
    }
  }
  if (forbiddenHits === 0) {
    ok("zero Supabase/legacy-role references in baseline executable SQL")
  }

  // Comments may document the mapping; string literals are allowed only for
  // known product identifiers / human messages.
  const ALLOWED_STRING_LITERALS = [/^storage\.bytes$/, /^Not authenticated$/]
  const forbiddenStringRe = /(auth\.(?:uid|jwt|role|users)|storage\.(?!bytes\b)|service_role|supabase)/i
  const badStrings = strings.filter(
    (value) =>
      forbiddenStringRe.test(value) &&
      !ALLOWED_STRING_LITERALS.some((allowed) => allowed.test(value))
  )
  if (badStrings.length > 0) {
    fail(
      `baseline string literals contain legacy tokens: ${JSON.stringify(
        [...new Set(badStrings)]
      )}`
    )
  } else {
    ok("no legacy tokens in baseline string literals (allowlist: 'storage.bytes', messages)")
  }

  const roleTokenRe = /\b(anon|authenticated|service_role)\b|supabase/i
  const badRoleStrings = strings.filter(
    (value) =>
      roleTokenRe.test(value) && !ALLOWED_STRING_LITERALS.some((allowed) => allowed.test(value))
  )
  // Natural-language "Not authenticated" is allowlisted above; anything else
  // that looks like a role identifier is not.
  if (badRoleStrings.length > 0) {
    fail(`legacy role names in string literals: ${JSON.stringify([...new Set(badRoleStrings)])}`)
  } else {
    ok("no legacy role identifiers in baseline string literals")
  }

  if (/handle_new_user/i.test(code)) {
    fail("baseline still references handle_new_user")
  } else {
    ok("handle_new_user trigger/function removed from baseline")
  }

  // --- Bangladesh-only defaults --------------------------------------------
  // Comments are stripped, so historical notes mentioning USD/UTC are
  // allowlisted; any USD literal left in executable SQL (table/function
  // defaults, coalesce fallbacks or seed rows) is a regression.
  const executableSql = stripCommentsKeepCode(baseline.raw)
  const usdLiterals = executableSql.match(/'USD'/gi) ?? []
  if (usdLiterals.length > 0) {
    fail(
      `baseline executable SQL still contains 'USD' currency defaults/fallbacks (${usdLiterals.length})`
    )
  } else {
    ok("zero 'USD' currency defaults/fallbacks in baseline executable SQL (comments allowlisted)")
  }

  const currencyDefaults = [
    ...executableSql.matchAll(/"currency" text default '([^']+)'::text/gi),
  ].map((match) => match[1])
  const nonBdtCurrencyDefaults = currencyDefaults.filter(
    (value) => value !== "BDT"
  )
  if (currencyDefaults.length !== 5 || nonBdtCurrencyDefaults.length > 0) {
    fail(
      `baseline currency column defaults must all be BDT; got ${JSON.stringify(currencyDefaults)}`
    )
  } else {
    ok("all 5 currency column defaults are BDT")
  }

  const storeTimezoneDefaults =
    /create table public\."stores"[\s\S]*?"timezone" text default 'Asia\/Dhaka'::text not null/i.test(
      executableSql
    ) &&
    /store_timezone text DEFAULT 'Asia\/Dhaka'::text/i.test(executableSql)
  if (!storeTimezoneDefaults) {
    fail("baseline store timezone defaults must be Asia/Dhaka (stores table + create_store)")
  } else {
    ok("store timezone defaults are Asia/Dhaka (stores table + create_store)")
  }

  // --- 3/4. app/lib call sites --------------------------------------------
  const callSites = collectCallSites()

  const authTables = new Set<string>()
  for (const file of readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith(".sql"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
    const { code: migrationCode } = splitSqlCode(sql)
    const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?("?[a-z_][a-z0-9_]*"?)/gi
    let match: RegExpExecArray | null
    while ((match = re.exec(migrationCode))) {
      authTables.add(match[1].replaceAll('"', ""))
    }
  }
  const allMigrationTables = new Set([...baseline.tables, ...authTables])

  const missingRpc = [...callSites.rpcNames]
    .filter((name) => !baseline.functions.has(name))
    .sort()
  if (missingRpc.length > 0) {
    fail(`.rpc() calls without a baseline function: ${missingRpc.join(", ")}`)
  } else {
    ok(`all ${callSites.rpcNames.size} .rpc() names in app/lib exist in ${baselineFile}`)
  }

  const missingFrom = [...callSites.tables]
    .filter((table) => !allMigrationTables.has(table))
    .sort()
  if (missingFrom.length > 0) {
    fail(`.from() calls without a matching table: ${missingFrom.join(", ")}`)
  } else {
    ok(
      `all ${callSites.tables.size} .from() tables in app/lib exist in db/migrations (baseline + auth)`
    )
  }

  const rpcWithoutCallSite = [...baseline.functions].filter(
    (name) => !callSites.rpcNames.has(name) && !/^app_current_/.test(name)
  )
  console.log(
    `note  ${rpcWithoutCallSite.length} baseline function(s) are internal/trigger helpers or not called via .rpc() in app/lib (expected)`
  )

  // --- ordering ------------------------------------------------------------
  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()
  const authIndex = migrationFiles.findIndex((name) => /_auth\.sql$/.test(name))
  const baselineIndex = migrationFiles.indexOf(baselineFile)
  const statusIndex = migrationFiles.findIndex((name) => /_auth_user_status\.sql$/.test(name))
  if (!(authIndex >= 0 && baselineIndex > authIndex && statusIndex > baselineIndex)) {
    fail(
      `migration order must be auth -> baseline -> status; got ${migrationFiles.join(", ")}`
    )
  } else {
    ok(`migration order: ${migrationFiles.join(" -> ")}`)
  }

  if (failures > 0) {
    console.error(`\n${failures} schema check(s) failed.`)
    process.exit(1)
  }
  console.log("\ncheck:schema passed.")
}

main()
