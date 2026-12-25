/**
 * Applies db/migrations/*.sql to Neon.
 *
 * Uses DATABASE_URL_UNPOOLED, the direct (non-pooler) connection: DDL inside an
 * explicit transaction and session state do not belong behind a transaction
 * pooler, and a migration runner should never depend on pooled connection reuse.
 *
 * Each pending file runs in its own transaction together with its
 * schema_migrations row, so a failure leaves neither partial schema nor a
 * record claiming the file ran. Changing an already-applied file is refused by
 * sha256 checksum.
 *
 *   pnpm db:migrate:neon
 *   pnpm db:migrate:neon -- --dry-run
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { Client } from "pg"

import {
  checksumSql,
  planMigrations,
  type AppliedMigration,
  type MigrationFile,
} from "../lib/db/migrations.ts"

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../db/migrations/", import.meta.url)
)

const CREATE_SCHEMA_MIGRATIONS = `
create table if not exists public.schema_migrations (
  name text primary key,
  applied_at timestamptz not null default now(),
  checksum text not null
)
`

function requireUnpooledDatabaseUrl(): string {
  const connectionString = process.env.DATABASE_URL_UNPOOLED?.trim()

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL_UNPOOLED is not set. Migrations use the direct (non-pooler) " +
        "Neon connection string - see .env.example."
    )
  }

  return connectionString
}

function loadMigrationFiles(): MigrationFile[] {
  const names = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  return names.map((name) => {
    const sql = readFileSync(join(MIGRATIONS_DIR, name), "utf8")

    return { name, sql, checksum: checksumSql(sql) }
  })
}

async function schemaMigrationsExists(client: Client): Promise<boolean> {
  const result = await client.query<{ present: boolean }>(
    "select to_regclass('public.schema_migrations') is not null as present"
  )

  return result.rows[0]?.present === true
}

async function readApplied(client: Client): Promise<AppliedMigration[]> {
  const result = await client.query<{ name: string; checksum: string }>(
    "select name, checksum from public.schema_migrations order by name"
  )

  return result.rows
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run")
  const connectionString = requireUnpooledDatabaseUrl()
  const files = loadMigrationFiles()
  const client = new Client({
    connectionString,
    application_name: "bikry-migrate",
  })

  await client.connect()

  try {
    // A dry run must not write anything, not even the bookkeeping table: when
    // it is absent there are no applied migrations to read.
    let applied: AppliedMigration[] = []

    if (dryRun) {
      if (await schemaMigrationsExists(client)) {
        applied = await readApplied(client)
      }
    } else {
      await client.query(CREATE_SCHEMA_MIGRATIONS)
      applied = await readApplied(client)
    }

    const plan = planMigrations(files, applied)

    if (plan.mismatched.length > 0) {
      const lines = plan.mismatched.map(
        (mismatch) =>
          `  ${mismatch.name} (applied ${mismatch.appliedChecksum}, local ${mismatch.localChecksum})`
      )

      throw new Error(
        `Refusing to migrate: ${plan.mismatched.length} applied file(s) have changed:\n` +
          `${lines.join("\n")}\n` +
          "Restore the applied file, or add a new migration instead."
      )
    }

    if (plan.pending.length === 0) {
      console.log("No pending migrations.")
      return
    }

    if (dryRun) {
      console.log(`Pending migrations (${plan.pending.length}):`)
      for (const file of plan.pending) {
        console.log(`  ${file.name}`)
      }
      return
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
          // Preserve the migration failure; the client is ending anyway.
        }
        throw error
      }

      console.log(`  applied  ${file.name}`)
    }

    console.log(`Applied ${plan.pending.length} migration(s).`)
  } finally {
    await client.end()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
