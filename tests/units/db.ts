/**
 * Neon/Postgres data-layer foundation.
 *
 * Mocked - no database, no network. Covers the boundaries that fail quietly or
 * dangerously if they regress: importing the pool without build-time env,
 * refusing unsafe RPC identifiers, single-row semantics, parameterised tenant
 * claims (no interpolation), and the pure migration plan logic.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { query, queryOne, rpc, type QueryClient } from "../../lib/db/query.ts"
import {
  checksumSql,
  planMigrations,
  sortMigrationFiles,
  type MigrationFile,
} from "../../lib/db/migrations.ts"

const { check, finish } = createChecker()

type RecordedQuery = { text: string; params: unknown[] | undefined }

function recordingClient(options: { rows?: unknown[] } = {}): {
  client: QueryClient
  calls: RecordedQuery[]
} {
  const calls: RecordedQuery[] = []

  const client: QueryClient = {
    async query(text, params) {
      calls.push({ text, params })
      return { rows: options.rows ?? [] }
    },
  }

  return { client, calls }
}

function migrationFile(name: string, sql: string): MigrationFile {
  return { name, sql, checksum: checksumSql(sql) }
}

async function main() {
  const originalDatabaseUrl = process.env.DATABASE_URL
  delete process.env.DATABASE_URL

  try {
    // --- Pool import and missing env --------------------------------------
    // Build has no database env. Importing the module must stay side-effect
    // free; only acquiring a pool/connection may complain.

    let poolModule: typeof import("../../lib/db/pool.ts") | undefined
    let importError: unknown

    try {
      poolModule = await import("../../lib/db/pool.ts")
    } catch (error) {
      importError = error
    }

    check(
      "importing the pool without DATABASE_URL does not throw",
      importError === undefined && typeof poolModule?.getPool === "function",
      importError
    )

    let connectError = ""

    try {
      await poolModule!.getPool().query("select 1")
    } catch (error) {
      connectError = error instanceof Error ? error.message : String(error)
    }

    check(
      "connecting without DATABASE_URL throws a clear error",
      connectError.includes("DATABASE_URL"),
      connectError
    )

    await poolModule!.closePool()

    const tenantModule = await import("../../lib/db/tenant.ts")

    let tenantError = ""

    try {
      await tenantModule.withTenantTransaction({ userId: "u" }, async () => "")
    } catch (error) {
      tenantError = error instanceof Error ? error.message : String(error)
    }

    check(
      "withTenantTransaction without DATABASE_URL fails clearly",
      tenantError.includes("DATABASE_URL"),
      tenantError
    )

    // --- rpc identifier validation ----------------------------------------
    // A function name is an identifier and cannot be bound as a parameter, so
    // the allow-list is the only thing standing between a caller and SQL text.

    let validCallCount = 0
    const rpcClient: QueryClient = {
      async query(text, params) {
        validCallCount += 1
        return {
          rows: [{ text, params }],
        }
      },
    }

    const rpcRows = await rpc<{ text: string; params: unknown[] }>(
      rpcClient,
      "create_order",
      ["store-1", 42]
    )

    check(
      "a valid rpc name builds a positional call with bind parameters",
      rpcRows[0]?.text === "SELECT * FROM create_order($1, $2)" &&
        JSON.stringify(rpcRows[0]?.params) === JSON.stringify(["store-1", 42]),
      rpcRows
    )

    const callsBeforeInjection = validCallCount

    for (const badName of [
      "create_order; drop table profiles",
      "create_order --",
      "public.create_order",
      "create_order(",
      'create "order"',
      "Create_Order",
      "1_order",
      "-order",
      "",
      "order\nSELECT 1",
    ]) {
      let rejected = false

      try {
        await rpc(rpcClient, badName, [])
      } catch {
        rejected = true
      }

      check(`rpc rejects unsafe identifier ${JSON.stringify(badName)}`, rejected)
    }

    check(
      "rejected identifiers never reach the database",
      validCallCount === callsBeforeInjection,
      { before: callsBeforeInjection, after: validCallCount }
    )

    const noParamRows = await rpc<{ text: string }>(rpcClient, "_health_check_2")
    check(
      "a zero-argument rpc call renders empty parentheses",
      noParamRows[0]?.text === "SELECT * FROM _health_check_2()",
      noParamRows
    )

    // --- query and queryOne ------------------------------------------------

    const queryParams: RecordedQuery[] = []
    const paramClient: QueryClient = {
      async query(text, params) {
        queryParams.push({ text, params })
        return { rows: [{ id: 1 }] }
      },
    }

    const rows = await query<{ id: number }>(
      paramClient,
      "select id from things where id = $1",
      [1]
    )

    check(
      "query returns rows and forwards parameters",
      rows.length === 1 &&
        rows[0].id === 1 &&
        queryParams[0]?.params?.[0] === 1,
      { rows, queryParams }
    )

    check(
      "queryOne returns null when nothing matched",
      (await queryOne(recordingClient({ rows: [] }).client, "select 1")) === null
    )

    const one = await queryOne<{ id: string }>(
      recordingClient({ rows: [{ id: "a" }] }).client,
      "select 1"
    )

    check("queryOne returns the single row", one?.id === "a", one)

    let tooManyError = ""

    try {
      await queryOne(
        recordingClient({ rows: [{ id: "a" }, { id: "b" }] }).client,
        "select 1"
      )
    } catch (error) {
      tooManyError = error instanceof Error ? error.message : String(error)
    }

    check(
      "queryOne throws when more than one row comes back",
      tooManyError.includes("at most one"),
      tooManyError
    )

    // --- Tenant context ----------------------------------------------------
    // The ids are deliberately hostile: they must travel as bind parameters and
    // must never appear in the SQL text.

    const injectionUser = "user-'||pg_sleep(10)--"
    const injectionWorkspace = "ws-$$;drop table stores;--"
    const tenant = recordingClient()

    const result = await tenantModule.transactionWithContext(
      tenant.client,
      {
        userId: injectionUser,
        workspaceId: injectionWorkspace,
        actor: "user",
      },
      async () => "done"
    )

    check("the transaction returns the callback value", result === "done")

    check(
      "the transaction opens with BEGIN and closes with COMMIT",
      tenant.calls[0]?.text === "BEGIN" &&
        tenant.calls.at(-1)?.text === "COMMIT",
      tenant.calls
    )

    const claimCalls = tenant.calls.filter((call) =>
      call.text.includes("set_config")
    )

    check(
      "claims use set_config(name, value, true) with bind parameters",
      claimCalls.length === 3 &&
        claimCalls.every(
          (call) =>
            call.text === "select set_config($1, $2, true)" &&
            call.params?.length === 2
        ),
      claimCalls
    )

    check(
      "tenant ids are bound as parameters, never interpolated into SQL",
      claimCalls.some(
        (call) =>
          call.params?.[0] === "app.user_id" &&
          call.params?.[1] === injectionUser
      ) &&
        claimCalls.some(
          (call) =>
            call.params?.[0] === "app.workspace_id" &&
            call.params?.[1] === injectionWorkspace
        ) &&
        claimCalls.some(
          (call) =>
            call.params?.[0] === "app.actor" && call.params?.[1] === "user"
        ) &&
        tenant.calls.every(
          (call) =>
            !call.text.includes(injectionUser) &&
            !call.text.includes(injectionWorkspace)
        ),
      tenant.calls
    )

    const service = recordingClient()
    await tenantModule.transactionWithContext(
      service.client,
      { workspaceId: "ws-1", actor: "service" },
      async () => undefined
    )

    const serviceClaims = service.calls.filter((call) =>
      call.text.includes("set_config")
    )

    check(
      "a service transaction sets app.actor=service and workspace scope",
      serviceClaims.some(
        (call) =>
          call.params?.[0] === "app.actor" && call.params?.[1] === "service"
      ) &&
        serviceClaims.some(
          (call) =>
            call.params?.[0] === "app.workspace_id" &&
            call.params?.[1] === "ws-1"
        ) &&
        !serviceClaims.some((call) => call.params?.[0] === "app.user_id"),
      serviceClaims
    )

    const rollback = recordingClient()
    let thrown: unknown

    try {
      await tenantModule.transactionWithContext(
        rollback.client,
        { userId: "u-1" },
        async () => {
          throw new Error("boom")
        }
      )
    } catch (error) {
      thrown = error
    }

    check(
      "a failed transaction rolls back, skips COMMIT, and rethrows",
      thrown instanceof Error &&
        thrown.message === "boom" &&
        rollback.calls.some((call) => call.text === "ROLLBACK") &&
        !rollback.calls.some((call) => call.text === "COMMIT"),
      rollback.calls
    )

    // --- Migration plan (pure, no database) --------------------------------

    check(
      "checksumSql is the sha256 hex of the migration text",
      checksumSql("") ===
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" &&
        checksumSql("select 1;").length === 64,
      checksumSql("")
    )

    check(
      "one character changes the checksum",
      checksumSql("select 1;") !== checksumSql("select 1; ")
    )

    const files = [
      migrationFile("0010_c.sql", "select 3;"),
      migrationFile("0002_b.sql", "select 2;"),
      migrationFile("0001_a.sql", "select 1;"),
    ]

    const ordered = sortMigrationFiles(files).map((file) => file.name)

    check(
      "migration files are ordered by filename",
      JSON.stringify(ordered) ===
        JSON.stringify(["0001_a.sql", "0002_b.sql", "0010_c.sql"]),
      ordered
    )

    const plan = planMigrations(files, [
      { name: "0001_a.sql", checksum: checksumSql("select 1;") },
      { name: "0002_b.sql", checksum: checksumSql("select 2;") },
    ])

    check(
      "applied matching files are skipped and only pending files remain",
      JSON.stringify(plan.pending.map((file) => file.name)) ===
        JSON.stringify(["0010_c.sql"]) && plan.mismatched.length === 0,
      plan
    )

    const drifted = planMigrations(files, [
      { name: "0001_a.sql", checksum: checksumSql("select 0;") },
    ])

    check(
      "an applied file whose checksum changed is flagged",
      drifted.mismatched.length === 1 &&
        drifted.mismatched[0].name === "0001_a.sql" &&
        drifted.mismatched[0].appliedChecksum === checksumSql("select 0;") &&
        drifted.mismatched[0].localChecksum === checksumSql("select 1;"),
      drifted.mismatched
    )

    check(
      "a checksum mismatch does not hide pending files",
      JSON.stringify(drifted.pending.map((file) => file.name)) ===
        JSON.stringify(["0002_b.sql", "0010_c.sql"]),
      drifted.pending
    )

    const superseded = planMigrations(files, [
      { name: "0000_old.sql", checksum: "a".repeat(64) },
    ])

    check(
      "an applied migration missing from disk is ignored",
      superseded.pending.length === 3 && superseded.mismatched.length === 0,
      superseded
    )
  } finally {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl
    }
  }

  finish("db")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
