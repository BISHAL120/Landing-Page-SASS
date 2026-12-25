import { createHash } from "node:crypto"

/**
 * Pure pieces of the Neon migration runner.
 *
 * Kept apart from `scripts/db-migrate.ts` so ordering, pending calculation and
 * checksum drift can be tested without a database.
 */
export type MigrationFile = {
  name: string
  sql: string
  checksum: string
}

export type AppliedMigration = {
  name: string
  checksum: string
}

export type ChecksumMismatch = {
  name: string
  appliedChecksum: string
  localChecksum: string
}

export type MigrationPlan = {
  pending: MigrationFile[]
  mismatched: ChecksumMismatch[]
}

/** sha256 hex of a migration's UTF-8 text, the identity stored when applied. */
export function checksumSql(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex")
}

/** Filename order, compared by code unit so it is stable across locales. */
export function sortMigrationFiles<T extends { name: string }>(
  files: T[]
): T[] {
  return [...files].sort((a, b) => {
    if (a.name < b.name) return -1
    if (a.name > b.name) return 1
    return 0
  })
}

/**
 * Computes what would run and what has drifted, without touching a database.
 *
 * Pending is every file not recorded in `schema_migrations`, in filename order.
 * A mismatch is an applied file whose current content hashes differently:
 * editing a migration after it ran means databases differ depending on when
 * they were migrated, so the runner refuses instead of guessing. An applied
 * migration missing from disk is ignored - it may have been superseded, and the
 * database already carries its result.
 */
export function planMigrations(
  files: MigrationFile[],
  applied: AppliedMigration[]
): MigrationPlan {
  const appliedChecksums = new Map(
    applied.map((migration) => [migration.name, migration.checksum])
  )
  const ordered = sortMigrationFiles(files)
  const mismatched: ChecksumMismatch[] = []
  const pending: MigrationFile[] = []

  for (const file of ordered) {
    const appliedChecksum = appliedChecksums.get(file.name)

    if (appliedChecksum === undefined) {
      pending.push(file)
    } else if (appliedChecksum !== file.checksum) {
      mismatched.push({
        name: file.name,
        appliedChecksum,
        localChecksum: file.checksum,
      })
    }
  }

  return { pending, mismatched }
}
