/**
 * Test configuration.
 *
 * The suite runs against whichever Supabase project you point it at, and it
 * creates and deletes its own data, so aiming it at a hosted development
 * project is safe.
 *
 *   pnpm test          -> uses the credentials in .env
 *   pnpm test:local    -> uses the local stack's well-known defaults
 */

/**
 * The local Supabase stack ships fixed credentials that are identical for
 * every developer and are not secrets. They are inlined here so a local run
 * needs no configuration at all.
 */
const LOCAL_DEFAULTS = {
  url: "http://127.0.0.1:54321",
  publishableKey: "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH",
  serviceRoleKey: "sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz",
} as const

export type TestConfig = {
  url: string
  publishableKey: string
  serviceRoleKey: string
  target: "LOCAL" | "HOSTED"
}

function requireEnv(name: string): string {
  const value = process.env[name]

  if (!value) {
    console.error(
      `Missing ${name}.\n` +
        `Either run \`pnpm test:local\` against the local stack, or copy the ` +
        `credentials for your hosted project into .env.`
    )
    process.exit(2)
  }

  return value
}

export function loadTestConfig(): TestConfig {
  if (process.env.SUPABASE_TARGET === "local") {
    return {
      url: LOCAL_DEFAULTS.url,
      publishableKey: LOCAL_DEFAULTS.publishableKey,
      serviceRoleKey: LOCAL_DEFAULTS.serviceRoleKey,
      target: "LOCAL",
    }
  }

  const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL")

  // A local URL in HOSTED mode means the local defaults were not applied and
  // the run is about to hit whatever project `.env` names — usually because
  // the suite was invoked directly instead of through `pnpm test:local`.
  // Running migrations-dependent checks against the wrong database produces
  // failures that look like real regressions, so this stops instead.
  if (isLocalUrl(url)) {
    console.error(
      `NEXT_PUBLIC_SUPABASE_URL points at a local address (${url}) but the ` +
        `tests are in HOSTED mode.\n` +
        `Run \`pnpm test:local\` to use the local stack, or point .env at the ` +
        `project you meant to test.`
    )
    process.exit(2)
  }

  // Named explicitly: these suites create and delete their own fixtures, which
  // is safe against a development project but is not something to discover
  // afterwards from the logs.
  console.error(`Isolation tests are running against ${url}`)

  return {
    url,
    // `||` rather than `??`: a `.env` copied straight from `.env.example`
    // carries this key as an empty string, which is not nullish, so the
    // fallback never ran and the suite died later with an opaque 401.
    publishableKey:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
      requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    serviceRoleKey: requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
    target: "HOSTED",
  }
}

/** True for the addresses the local Supabase CLI stack uses. */
function isLocalUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url)

    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname.endsWith(".localhost")
    )
  } catch {
    return false
  }
}

/**
 * Small assertion helper shared by the suites.
 *
 * Returns the running failure count so a suite can print a summary and choose
 * its exit code without keeping its own tally.
 */
export function createChecker() {
  let failures = 0

  return {
    check(label: string, passed: boolean, detail?: unknown) {
      if (passed) {
        console.log(`  PASS  ${label}`)
        return
      }

      failures += 1
      console.error(`  FAIL  ${label}`)
      if (detail !== undefined) {
        console.error(`        ${JSON.stringify(detail)}`)
      }
    },
    get failures() {
      return failures
    },
    finish(suiteName: string) {
      console.log()

      if (failures > 0) {
        console.error(`${failures} ${suiteName} check(s) failed.`)
        process.exit(1)
      }

      console.log(`All ${suiteName} checks passed.`)
    },
  }
}
