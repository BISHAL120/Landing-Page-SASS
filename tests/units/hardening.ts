/**
 * Release hygiene: migrations and the baseline security headers.
 *
 * Pure - no database, no network. These are checks that cost nothing to run and
 * catch a class of mistake that is otherwise invisible until it reaches a
 * database: a duplicated migration version, a filename the CLI will not pick up,
 * or a security header quietly dropped from the config.
 *
 * The full "build a fresh database from every migration" replay needs Docker and
 * a running Supabase stack, so it is a separate manual step (`pnpm db:reset`) -
 * see RUNBOOKS.md.
 *
 *   pnpm test:units
 */
import { readdirSync } from "node:fs"

import { createChecker } from "../helpers/env.ts"
import nextConfig from "../../next.config.ts"

const { check, finish } = createChecker()

const MIGRATIONS = new URL("../../supabase/migrations/", import.meta.url)

async function main() {
  // --- Migrations ----------------------------------------------------------

  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"))

  check(
    "there are migrations to check",
    files.length > 50,
    `${files.length} migration files`
  )

  check(
    "every migration is named <14 digits>_<lowercase name>.sql",
    files.every((name) => /^\d{14}_[a-z0-9_]+\.sql$/.test(name)),
    files.filter((name) => !/^\d{14}_[a-z0-9_]+\.sql$/.test(name))
  )

  // A duplicated version is the failure the earlier stranded-fix bug was made
  // of: the second file with a version already applied is never run.
  const versions = files.map((name) => name.slice(0, 14))
  const duplicates = versions.filter(
    (version, index) => versions.indexOf(version) !== index
  )

  check("no two migrations share a version", duplicates.length === 0, duplicates)

  // The CLI applies in filename order, which is why the prefix is fixed-width.
  check(
    "sorting by name matches sorting by version",
    [...versions].sort().join() === [...versions].sort((a, b) => a.localeCompare(b)).join()
  )

  // --- Baseline security headers -------------------------------------------

  const configured = await nextConfig.headers?.()
  const applied = configured?.[0]?.headers ?? []
  const keys = applied.map((header) => header.key)

  check(
    "the security headers apply to every path",
    configured?.[0]?.source === "/:path*",
    configured?.[0]?.source
  )

  for (const required of [
    "X-Content-Type-Options",
    "X-Frame-Options",
    "Referrer-Policy",
    "Permissions-Policy",
    "Strict-Transport-Security",
  ]) {
    check(`the ${required} header is set`, keys.includes(required), keys)
  }

  // Clickjacking and MIME sniffing are the two that matter most on a page that
  // renders merchant content, so their values are checked rather than their
  // presence alone.
  check(
    "frames are restricted to the same origin",
    applied.find((header) => header.key === "X-Frame-Options")?.value ===
      "SAMEORIGIN",
    applied.find((header) => header.key === "X-Frame-Options")
  )

  check(
    "content types are not sniffed",
    applied.find((header) => header.key === "X-Content-Type-Options")?.value ===
      "nosniff",
    applied.find((header) => header.key === "X-Content-Type-Options")
  )

  finish("hardening")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
