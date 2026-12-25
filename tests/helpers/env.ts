/**
 * Test configuration for the legacy isolation suites.
 *
 * Those suites were written against the Supabase stack that has been removed.
 * They are preserved (not deleted) as the behavioural specification and mapped
 * to the Phase E2 Neon/PGlite suites in `tests/isolation/README-neon.md`; they
 * exit with an explicit message rather than a cryptic missing-env error.
 */

export type TestConfig = {
  url: string
  publishableKey: string
  serviceRoleKey: string
  target: "LOCAL" | "HOSTED"
}

const LEGACY_ISOLATION_MESSAGE =
  "These legacy Supabase-era suites are preserved as specification only; they are " +
  "not runnable against the Neon/PGlite stack.\n" +
  "Run `pnpm test:isolation:neon` for the local PGlite isolation suites " +
  "(no env required), or see tests/isolation/README-neon.md."

export function loadTestConfig(): TestConfig {
  console.error(LEGACY_ISOLATION_MESSAGE)
  process.exit(2)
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
