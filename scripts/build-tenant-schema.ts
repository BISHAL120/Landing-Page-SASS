/**
 * Generates db/tenant-migrations/0001_business_schema.sql from the baseline
 * migration plus later app migrations, keeping ONLY the tenant business tables
 * (see lib/tenancy/business-tables.ts) and the enums/columns/constraints/indexes
 * they need.
 *
 * Control-plane tables (auth, workspaces, billing, plans, registry, admin,
 * marketplace, usage) are intentionally not copied into a tenant database as a
 * second source of truth. Foreign keys to control-plane tables are dropped;
 * foreign keys between business tables are kept. The pages.current_publication_id
 * -> publications cycle is dropped because publications.page_id already points
 * the other way.
 *
 * Later migrations (e.g. 0020_courier.sql and 0021_courier2.sql) add business
 * tables/columns/constraints that are not in the generated baseline, so the
 * generator replays them in order and keeps the final business state.
 *
 *   pnpm db:tenant:build
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  BUSINESS_TABLES,
  BUSINESS_TABLE_NAMES,
  CONTROL_PLANE_TABLES,
} from "../lib/tenancy/business-tables.ts"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")
const OUTPUT_DIR = join(ROOT, "db/tenant-migrations")
const OUTPUT = join(OUTPUT_DIR, "0001_business_schema.sql")

function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => {
      const index = line.indexOf("--")
      return index === -1 ? line : line.slice(0, index)
    })
    .join("\n")
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = []
  let current = ""
  let depth = 0
  let inSingle = false
  let inDouble = false

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    const next = body[i + 1]

    if (inSingle) {
      current += ch
      if (ch === "'") {
        if (next === "'") {
          current += next
          i++
        } else {
          inSingle = false
        }
      }
      continue
    }

    if (inDouble) {
      current += ch
      if (ch === '"') {
        if (next === '"') {
          current += next
          i++
        } else {
          inDouble = false
        }
      }
      continue
    }

    if (ch === "'") {
      inSingle = true
      current += ch
      continue
    }

    if (ch === '"') {
      inDouble = true
      current += ch
      continue
    }

    if (ch === "(") depth++
    if (ch === ")") depth--

    if (ch === "," && depth === 0) {
      parts.push(current)
      current = ""
      continue
    }

    current += ch
  }

  if (current.trim().length > 0) parts.push(current)
  return parts
}

function main(): void {
  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()
  const baselineIndex = migrationFiles.findIndex((name) =>
    /_baseline\.sql$/.test(name)
  )

  if (baselineIndex === -1) {
    throw new Error("No *_baseline.sql migration found in db/migrations")
  }

  // Baseline first, then every later migration in filename order so business
  // tables/columns/constraints added after the baseline (courier) land in the
  // tenant schema with their final shape. Earlier files are auth/control-plane
  // only and are filtered out below.
  const raw = migrationFiles
    .slice(baselineIndex)
    .map((name) =>
      stripComments(readFileSync(join(MIGRATIONS_DIR, name), "utf8"))
    )
    .join("\n")

  const business = new Set(BUSINESS_TABLE_NAMES)

  const tables = new Map<string, string>()
  const constraints = new Map<string, string>()

  for (const match of raw.matchAll(
    /^create table public\."?([a-z_]+)"? \(([\s\S]*?)\n\);$/gim
  )) {
    const table = match[1]!
    const body = match[2]!
    const columns: string[] = []

    // Inline `constraint` clauses (used by 0020_courier.sql) are lifted into
    // the alter-table constraint map so later DROP/ADD overrides (0021) win;
    // otherwise the generated schema would carry both the old and new check.
    for (const item of splitTopLevel(body)) {
      const trimmed = item.trim()
      const inline = trimmed.match(
        /^constraint\s+"?([a-z_]+)"?\s+([\s\S]+)$/i
      )

      if (inline) {
        const name = inline[1]!
        if (business.has(table)) {
          const fk = trimmed.match(
            /foreign key \([^)]+\) references public\."?([a-z_]+)"?/i
          )
          const referenced = fk?.[1]
          const keep =
            !referenced ||
            (business.has(referenced) &&
              !(table === "pages" && referenced === "publications"))

          if (keep) {
            constraints.set(
              `${table}:${name}`,
              `alter table public."${table}" add constraint "${name}" ${inline[2]};`
            )
          }
        }
        continue
      }

      if (trimmed.length > 0) columns.push(`  ${trimmed}`)
    }

    tables.set(table, `create table public."${table}" (\n${columns.join(",\n")}\n);`)
  }

  const enums = new Map<string, string>()
  for (const match of raw.matchAll(
    /^create type public\.("?[a-z_]+"?) as enum \(([\s\S]*?)\);$/gim
  )) {
    enums.set(match[1].replaceAll('"', ""), match[0])
  }

  const addedColumns: string[] = []

  for (const match of raw.matchAll(
    /^alter table public\."?([a-z_]+)"?\s+(add constraint|drop constraint|add column)\s+(?:if exists\s+|if not exists\s+)?"?([a-z_]+)"?([\s\S]*?);$/gim
  )) {
    const table = match[1]
    if (!table || !business.has(table)) continue

    const kind = match[2]?.toLowerCase()
    const name = match[3]
    const statement = match[0]

    if (kind === "drop constraint") {
      constraints.delete(`${table}:${name}`)
      continue
    }

    if (kind === "add column") {
      addedColumns.push(statement)
      continue
    }

    const fk = statement.match(
      /foreign key \([^)]+\) references public\."?([a-z_]+)"?/i
    )

    if (fk) {
      const referenced = fk[1]
      if (!business.has(referenced)) continue
      if (table === "pages" && referenced === "publications") continue
    }

    constraints.set(`${table}:${name}`, statement)
  }

  const indexes: string[] = []
  for (const match of raw.matchAll(
    /^create (?:unique )?index [\s\S]*? on public\."?([a-z_]+)"?[\s\S]*?;$/gim
  )) {
    if (business.has(match[1])) {
      indexes.push(match[0])
    }
  }

  const usedEnums = new Set<string>()
  const scan = [
    ...BUSINESS_TABLE_NAMES.map((name) => tables.get(name) ?? ""),
    ...addedColumns,
    ...constraints.values(),
  ].join("\n")
  for (const match of scan.matchAll(/public\.([a-z_]+)/g)) {
    if (enums.has(match[1])) usedEnums.add(match[1])
  }

  const lines: string[] = [
    "-- GENERATED by scripts/build-tenant-schema.ts - do not hand-edit.",
    "--",
    "-- Business-data schema for an isolated premium tenant Neon database.",
    "-- Contains ONLY tenant business tables plus the enums they use. Control-",
    "-- plane tables (auth, profiles, workspaces, billing, plans/entitlements,",
    "-- routing registry, admin, marketplace/global, usage) stay in the shared",
    "-- control-plane database and are NOT duplicated here.",
    "--",
    "-- Differences from 0002_baseline.sql:",
    "--   - foreign keys to control-plane tables are omitted (no control tables here)",
    "--   - pages.current_publication_id -> publications(id) FK is omitted to break",
    "--     the pages <-> publications cycle (publications.page_id remains)",
    "--   - triggers and RLS policies are omitted; the isolated project is the",
    "--     tenant boundary and provisioning copies rows verbatim",
    "--   - business tables/columns/constraints added by later migrations",
    "--     (courier: 0020_courier.sql, 0021_courier2.sql) are included",
    "--",
    "-- Control-plane tables intentionally excluded:",
    ...CONTROL_PLANE_TABLES.map((name) => `--   - ${name}`),
    "",
    "-- Enums",
  ]

  for (const name of [...usedEnums].sort()) {
    lines.push(enums.get(name)!)
  }

  lines.push("", "-- Business tables (parents before children)")
  for (const table of BUSINESS_TABLES) {
    const ddl = tables.get(table.name)
    if (!ddl) {
      throw new Error(`Migration sources are missing business table ${table.name}`)
    }
    lines.push(ddl)
  }

  if (addedColumns.length > 0) {
    lines.push("", "-- Columns added by later migrations")
    lines.push(...addedColumns)
  }

  const constraintList = [...constraints.values()]
  lines.push("", "-- Constraints (keys, unique, check; business FKs only)")
  lines.push(...constraintList)

  lines.push("", "-- Indexes")
  lines.push(...indexes)

  if (constraintList.length === 0 || indexes.length === 0) {
    throw new Error("Extraction produced no constraints or indexes")
  }

  mkdirSync(OUTPUT_DIR, { recursive: true })
  writeFileSync(OUTPUT, `${lines.join("\n")}\n`, "utf8")

  console.log(
    `Wrote ${OUTPUT}: ${BUSINESS_TABLES.length} business tables, ` +
      `${usedEnums.size} enums, ${constraintList.length} constraints, ` +
      `${indexes.length} indexes.`
  )
}

main()
