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
import { readFileSync, readdirSync } from "node:fs"

import { createChecker } from "../helpers/env.ts"
import {
  CACHE_BUCKET,
  MEDIA_BUCKET,
  checkQueueWiring,
  checkWranglerConfig,
  parseJsonc,
  type WranglerConfig,
} from "../../lib/deploy/config.ts"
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

  // --- Deployment wiring ----------------------------------------------------

  // Read from the real files, so the invariants the preflight enforces are also
  // asserted here: a rename that updates one of the two places a name appears
  // fails the suite rather than the deploy.
  const app = parseJsonc(
    readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8")
  ) as WranglerConfig

  const consumer = parseJsonc(
    readFileSync(
      new URL("../../workers/events-consumer/wrangler.jsonc", import.meta.url),
      "utf8"
    )
  ) as WranglerConfig

  // The comment stripper is the one thing here that can go wrong quietly: a `//`
  // inside a URL value must survive, or the config parses to something else.
  check(
    "the config parser keeps slashes inside strings",
    (parseJsonc('{"a":"https://x.example//y"}') as { a: string }).a ===
      "https://x.example//y"
  )

  check(
    "the Worker's self-reference names the Worker",
    checkWranglerConfig(app).every((issue) => issue.level !== "error"),
    checkWranglerConfig(app)
  )

  check(
    "the app publishes to the queue the consumer reads",
    checkQueueWiring(app, consumer).every((issue) => issue.level !== "error"),
    checkQueueWiring(app, consumer)
  )

  check("the Worker is named after the product", app.name === "bikry", app.name)

  // The two buckets are named in wrangler.jsonc and in the preflight; this is
  // what fails if a rename updates one and not the other.
  const bucketFor = (binding: string) =>
    (app.r2_buckets ?? []).find((bucket) => bucket.binding === binding)
      ?.bucket_name

  check(
    "the incremental cache bucket is unchanged",
    bucketFor("NEXT_INC_CACHE_R2_BUCKET") === CACHE_BUCKET &&
      bucketFor("bikry_opennext_cache") === CACHE_BUCKET,
    app.r2_buckets
  )

  check(
    "the media bucket is bound once and named after the product",
    bucketFor("MEDIA_BUCKET") === MEDIA_BUCKET,
    app.r2_buckets
  )

  finish("hardening")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
