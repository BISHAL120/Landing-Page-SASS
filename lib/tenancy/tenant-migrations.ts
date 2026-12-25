import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  checksumSql,
  planMigrations,
  sortMigrationFiles,
  type AppliedMigration,
  type MigrationFile,
} from "../db/migrations"
import type { QueryClient } from "../db/query"

/**
 * Applies tenant-database migrations (db/tenant-migrations/*.sql) to an
 * isolated tenant database using the same checksum/order/transaction rules as
 * the control-plane runner. The SQL is business-data only; auth and control-
 * plane tables are never created here.
 */

const TENANT_MIGRATIONS_DIR = fileURLToPath(
  new URL("../../db/tenant-migrations/", import.meta.url)
)

const CREATE_SCHEMA_MIGRATIONS = `
create table if not exists public.schema_migrations (
  name text primary key,
  applied_at timestamptz not null default now(),
  checksum text not null
)
`

export function loadTenantMigrationFiles(
  directory: string = TENANT_MIGRATIONS_DIR
): MigrationFile[] {
  const names = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  return names.map((name) => {
    const sql = readFileSync(join(directory, name), "utf8")
    return { name, sql, checksum: checksumSql(sql) }
  })
}

export function tenantSchemaVersionFor(files: readonly MigrationFile[]): number {
  return files.reduce((max, file) => {
    const match = file.name.match(/^(\d+)/)
    const version = match ? Number(match[1]) : 0
    return Number.isFinite(version) ? Math.max(max, version) : max
  }, 0)
}

export type TenantMigrationResult = {
  applied: string[]
  schemaVersion: number
}

export async function runTenantMigrations(
  client: QueryClient,
  options: { files?: MigrationFile[] } = {}
): Promise<TenantMigrationResult> {
  const files = sortMigrationFiles(
    options.files ?? loadTenantMigrationFiles()
  )

  await client.query(CREATE_SCHEMA_MIGRATIONS)

  const appliedRows = await client.query(
    "select name, checksum from public.schema_migrations order by name"
  )
  const applied = appliedRows.rows as AppliedMigration[]

  const plan = planMigrations(files, applied)

  if (plan.mismatched.length > 0) {
    const lines = plan.mismatched.map(
      (mismatch) =>
        `  ${mismatch.name} (applied ${mismatch.appliedChecksum}, local ${mismatch.localChecksum})`
    )
    throw new Error(
      `Refusing to migrate tenant database: ${plan.mismatched.length} applied file(s) have changed:\n` +
        `${lines.join("\n")}\nRestore the applied file, or add a new migration instead.`
    )
  }

  for (const file of plan.pending) {
    await client.query("BEGIN")
    try {
      await client.query(file.sql)
      await client.query(
        "insert into public.schema_migrations (name, checksum) values ($1, $2)",
        [file.name, file.checksum]
      )
      await client.query("COMMIT")
    } catch (error) {
      try {
        await client.query("ROLLBACK")
      } catch {
        // Preserve the migration error.
      }
      throw error
    }
  }

  return {
    applied: plan.pending.map((file) => file.name),
    schemaVersion: tenantSchemaVersionFor(files),
  }
}
