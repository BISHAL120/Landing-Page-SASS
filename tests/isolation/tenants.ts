/**
 * The tenant registry and operation queue.
 *
 * What matters here is that a request is a *request*: it is recorded and audited
 * for an operator, refused for anybody else, and it never moves a tenant by
 * itself. The provisioning worker that would perform it does not exist yet, so a
 * queue entry that changed `storage_mode` would be a half-migration.
 *
 *   pnpm legacy:tenants
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "tenants-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `tenant-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Tester` },
  })

  if (error || !created.user) {
    throw new Error(`could not create ${name}: ${error?.message}`)
  }

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in ${name}: ${signInError.message}`)
  }

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    { workspace_name: `${name} Workspace`, workspace_slug: `tenant-${name}-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

async function main() {
  console.log(`Tenant registry test (${config.target})\n`)

  let operator: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    operator = await createFixture("operator")
    outsider = await createFixture("outsider")

    const { error: grantError } = await admin.from("platform_admins").insert({
      user_id: operator.userId,
      email: `tenant-operator-${RUN_ID}@example.com`,
      note: "tenant test",
    })

    if (grantError) {
      throw new Error(`could not grant the operator: ${grantError.message}`)
    }

    // -----------------------------------------------------------------------
    // The registry row
    // -----------------------------------------------------------------------

    const { data: registry } = await admin
      .from("tenant_databases")
      .select("storage_mode, provisioning_status, schema_version")
      .eq("workspace_id", outsider.workspaceId)
      .single()

    check(
      "a new workspace is registered as shared and ready",
      registry?.storage_mode === "SHARED" &&
        registry?.provisioning_status === "READY",
      registry
    )

    // -----------------------------------------------------------------------
    // Only an operator may queue an operation
    // -----------------------------------------------------------------------

    const { error: outsiderRequestError } = await outsider.client.rpc(
      "admin_request_tenant_operation",
      {
        p_workspace_id: outsider.workspaceId,
        p_kind: "PROVISION_DEDICATED",
        p_reason: "not mine to ask",
      }
    )

    check(
      "a merchant cannot queue a tenant operation",
      outsiderRequestError?.code === "42501",
      outsiderRequestError?.code
    )

    const { data: operationId, error: requestError } = await operator.client.rpc(
      "admin_request_tenant_operation",
      {
        p_workspace_id: outsider.workspaceId,
        p_kind: "PROVISION_DEDICATED",
        p_reason: "premium upgrade",
      }
    )

    check(
      "an operator can queue a provisioning request",
      !requestError && typeof operationId === "string",
      { error: requestError?.message, operationId }
    )

    const { data: operation } = await admin
      .from("tenant_operations")
      .select("kind, state, target_mode, reason")
      .eq("id", operationId ?? "")
      .single()

    check(
      "the request is recorded as REQUESTED with its target",
      operation?.state === "REQUESTED" &&
        operation?.kind === "PROVISION_DEDICATED" &&
        operation?.target_mode === "DEDICATED",
      operation
    )

    // -----------------------------------------------------------------------
    // A request does not move the tenant
    // -----------------------------------------------------------------------

    const { data: afterRequest } = await admin
      .from("tenant_databases")
      .select("storage_mode")
      .eq("workspace_id", outsider.workspaceId)
      .single()

    check(
      "queueing a request leaves the storage mode unchanged",
      afterRequest?.storage_mode === "SHARED",
      afterRequest
    )

    const { error: duplicateError } = await operator.client.rpc(
      "admin_request_tenant_operation",
      {
        p_workspace_id: outsider.workspaceId,
        p_kind: "PROVISION_DEDICATED",
        p_reason: "again",
      }
    )

    check(
      "a second request while one is open is refused",
      duplicateError?.code === "22023",
      duplicateError?.code
    )

    const { error: retryOpenError } = await operator.client.rpc(
      "admin_retry_tenant_operation",
      { p_operation_id: operationId, p_reason: "not failed" }
    )

    check(
      "only a failed operation can be retried",
      retryOpenError?.code === "22023",
      retryOpenError?.code
    )

    // A worker marks a failure; simulate one so the recovery path is exercised.
    const { error: failError } = await admin
      .from("tenant_operations")
      .update({
        state: "FAILED",
        attempts: 3,
        error_code: "X",
        error_detail: "boom",
      })
      .eq("id", operationId ?? "")

    const { error: retryHappyError } = await operator.client.rpc(
      "admin_retry_tenant_operation",
      { p_operation_id: operationId, p_reason: "transient" }
    )

    const { data: retried } = await admin
      .from("tenant_operations")
      .select("state, attempts, error_detail")
      .eq("id", operationId ?? "")
      .single()

    check(
      "a failed operation can be retried back to REQUESTED",
      !failError &&
        !retryHappyError &&
        retried?.state === "REQUESTED" &&
        retried?.attempts === 0 &&
        retried?.error_detail === null,
      { failError: failError?.message, retryError: retryHappyError?.message, retried }
    )

    // -----------------------------------------------------------------------
    // A schema migration can be queued and withdrawn
    // -----------------------------------------------------------------------

    const { data: migrateId, error: migrateError } = await operator.client.rpc(
      "admin_request_tenant_operation",
      {
        p_workspace_id: outsider.workspaceId,
        p_kind: "MIGRATE_SCHEMA",
        p_reason: "schema bump",
      }
    )

    const { error: cancelError } = await operator.client.rpc(
      "admin_cancel_tenant_operation",
      { p_operation_id: migrateId, p_reason: "wrong tenant" }
    )

    const { data: cancelledOperation } = await admin
      .from("tenant_operations")
      .select("state, target_schema_version")
      .eq("id", migrateId ?? "")
      .single()

    check(
      "a queued migration can be withdrawn",
      !migrateError &&
        !cancelError &&
        cancelledOperation?.state === "CANCELLED" &&
        cancelledOperation?.target_schema_version === 2,
      {
        migrateError: migrateError?.message,
        cancelError: cancelError?.message,
        cancelledOperation,
      }
    )

    // -----------------------------------------------------------------------
    // It is on the record
    // -----------------------------------------------------------------------

    const { data: auditRows } = await admin
      .from("platform_audit_log")
      .select("action, actor_id, details")
      .eq("actor_id", operator.userId)
      .eq("action", "tenant.operation_requested")

    check(
      "the request is audited with the operator and a reason",
      (auditRows ?? []).length >= 1 &&
        (auditRows ?? []).every(
          (row) => typeof (row.details as { reason?: unknown })?.reason === "string"
        ),
      auditRows
    )
  } finally {
    for (const fixture of [operator, outsider]) {
      if (fixture) {
        await admin.from("platform_admins").delete().eq("user_id", fixture.userId)

        const { data: workspaces } = await admin
          .from("workspaces")
          .select("id")
          .eq("created_by", fixture.userId)

        for (const workspace of workspaces ?? []) {
          await admin.from("workspaces").delete().eq("id", workspace.id)
        }

        await admin.auth.admin.deleteUser(fixture.userId)
      }
    }
  }

  console.log()
  finish("tenants")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
