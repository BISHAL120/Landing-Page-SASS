/**
 * Tenant registry and operation queue — Neon/PGlite port of
 * tests/isolation/tenants.ts.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  expectCode,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

async function createFixture(db: IsolationDb, name: string) {
  const user = await seedUser(db, {
    email: `tenant-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Workspace`,
    slug: `tenant-${name}-workspace`,
  })
  return { userId: user.id, email: user.email, workspaceId: workspace.id }
}

withIsolationDb(async (db) => {
  const operator = await createFixture(db, "operator")
  const outsider = await createFixture(db, "outsider")
  await grantPlatformAdmin(db, operator.userId, operator.email, "tenant test")

  // -------------------------------------------------------------------------
  // The registry row
  // -------------------------------------------------------------------------

  const registry = await db.service(async (client) => {
    const result = await client.query(
      `select storage_mode::text as storage_mode, provisioning_status::text as provisioning_status,
              schema_version
       from public.tenant_databases where workspace_id = $1`,
      [outsider.workspaceId]
    )
    return result.rows[0] as {
      storage_mode: string
      provisioning_status: string
      schema_version: number
    }
  })
  check(
    "a new workspace is registered as shared and ready",
    registry?.storage_mode === "SHARED" &&
      registry?.provisioning_status === "READY",
    registry
  )

  // -------------------------------------------------------------------------
  // Only an operator may queue an operation
  // -------------------------------------------------------------------------

  const outsiderRequest = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select public.admin_request_tenant_operation($1, $2, $3)",
          [outsider.workspaceId, "PROVISION_DEDICATED", "not mine to ask"]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot queue a tenant operation",
    outsiderRequest.ok,
    outsiderRequest.error
  )

  const request = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      const result = await client.query(
        "select public.admin_request_tenant_operation($1, $2, $3) as id",
        [outsider.workspaceId, "PROVISION_DEDICATED", "premium upgrade"]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  check(
    "an operator can queue a provisioning request",
    request.ok && typeof request.value === "string",
    request
  )
  if (!request.ok) return
  const operationId = request.value

  const operation = await db.service(async (client) => {
    const result = await client.query(
      `select kind::text as kind, state::text as state, target_mode::text as target_mode, reason
       from public.tenant_operations where id = $1`,
      [operationId]
    )
    return result.rows[0] as {
      kind: string
      state: string
      target_mode: string
      reason: string
    }
  })
  check(
    "the request is recorded as REQUESTED with its target",
    operation?.state === "REQUESTED" &&
      operation?.kind === "PROVISION_DEDICATED" &&
      operation?.target_mode === "DEDICATED",
    operation
  )

  // -------------------------------------------------------------------------
  // A request does not move the tenant
  // -------------------------------------------------------------------------

  const afterRequest = await db.service(async (client) => {
    const result = await client.query(
      "select storage_mode::text as storage_mode from public.tenant_databases where workspace_id = $1",
      [outsider.workspaceId]
    )
    return result.rows[0] as { storage_mode: string }
  })
  check(
    "queueing a request leaves the storage mode unchanged",
    afterRequest.storage_mode === "SHARED",
    afterRequest
  )

  const duplicate = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_request_tenant_operation($1, $2, $3)",
          [outsider.workspaceId, "PROVISION_DEDICATED", "again"]
        )
      }),
    "22023"
  )
  check(
    "a second request while one is open is refused",
    duplicate.ok,
    duplicate.error
  )

  const retryOpen = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_retry_tenant_operation($1, $2)",
          [operationId, "not failed"]
        )
      }),
    "22023"
  )
  check(
    "only a failed operation can be retried",
    retryOpen.ok,
    retryOpen.error
  )

  // A worker marks a failure; simulate one so the recovery path is exercised.
  await db.service(async (client) => {
    await client.query(
      `update public.tenant_operations
       set state = 'FAILED', attempts = 3, error_code = 'X', error_detail = 'boom'
       where id = $1`,
      [operationId]
    )
  })
  const retryHappy = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_retry_tenant_operation($1, $2)",
        [operationId, "transient"]
      )
    })
  )
  const retried = await db.service(async (client) => {
    const result = await client.query(
      `select state::text as state, attempts, error_detail
       from public.tenant_operations where id = $1`,
      [operationId]
    )
    return result.rows[0] as {
      state: string
      attempts: number
      error_detail: string | null
    }
  })
  check(
    "a failed operation can be retried back to REQUESTED",
    retryHappy.ok &&
      retried.state === "REQUESTED" &&
      retried.attempts === 0 &&
      retried.error_detail === null,
    { retryHappy, retried }
  )

  // -------------------------------------------------------------------------
  // A schema migration can be queued and withdrawn
  // -------------------------------------------------------------------------

  const migrate = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      const result = await client.query(
        "select public.admin_request_tenant_operation($1, $2, $3) as id",
        [outsider.workspaceId, "MIGRATE_SCHEMA", "schema bump"]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  if (!migrate.ok) throw new Error("migration request failed")
  const migrateId = migrate.value

  const cancel = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_cancel_tenant_operation($1, $2)",
        [migrateId, "wrong tenant"]
      )
    })
  )
  const cancelled = await db.service(async (client) => {
    const result = await client.query(
      `select state::text as state, target_schema_version
       from public.tenant_operations where id = $1`,
      [migrateId]
    )
    return result.rows[0] as {
      state: string
      target_schema_version: number | null
    }
  })
  check(
    "a queued migration can be withdrawn",
    cancel.ok &&
      cancelled.state === "CANCELLED" &&
      cancelled.target_schema_version === 2,
    { cancel, cancelled }
  )

  // -------------------------------------------------------------------------
  // It is on the record
  // -------------------------------------------------------------------------

  const auditRows = await db.service(async (client) => {
    const result = await client.query(
      `select action, actor_id::text as actor_id, details
       from public.platform_audit_log
       where actor_id = $1 and action = 'tenant.operation_requested'`,
      [operator.userId]
    )
    return result.rows as { details: { reason?: unknown } }[]
  })
  check(
    "the request is audited with the operator and a reason",
    auditRows.length >= 1 &&
      auditRows.every((row) => typeof row.details?.reason === "string"),
    auditRows
  )

  finish("tenants")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
