import {
  query,
  queryOne,
  type QueryClient,
} from "../db/query"
import { toIsoString, toIsoStringOrNull, toNumberOrNull } from "../db/values"

import {
  purgeBusinessRows,
} from "./business-data"
import type { TenantStatus, TenantStorageMode } from "./routing"

/**
 * Durable state for premium tenant provisioning.
 *
 * All reads/writes run through a shared-database service-actor transaction
 * (`withServiceTransaction` / withControlPlaneTransaction). connection_string_
 * encrypted is read only by the internal provisioning/routing path; admin and
 * user-facing queries never select it.
 */

export type PremiumPlanRecord = {
  planKey: string
  status: string
  currentPeriodStart: string
  currentPeriodEnd: string
}

export type TenantRegistryRecord = {
  workspaceId: string
  storageMode: TenantStorageMode
  status: TenantStatus
  neonProjectId: string | null
  neonBranchId: string | null
  region: string | null
  connectionStringEncrypted: string | null
  schemaVersion: number
  provisionedAt: string | null
  retainedUntil: string | null
  lastError: string | null
}

export type ProvisioningJobStep = {
  status: "completed" | "failed"
  at: string
  detail?: Record<string, unknown>
}

export type ProvisioningJobRecord = {
  id: string
  workspaceId: string
  kind: "upgrade" | "downgrade" | "retention_purge"
  idempotencyKey: string
  status: "pending" | "running" | "completed" | "failed" | "cancelled"
  currentStep: string | null
  steps: Record<string, ProvisioningJobStep>
  attempts: number
  errorCode: string | null
  errorDetail: string | null
  createdAt: string
  completedAt: string | null
}

export type ProvisioningRepository = {
  getWorkspacePlan(workspaceId: string): Promise<PremiumPlanRecord | null>
  getRegistry(workspaceId: string): Promise<TenantRegistryRecord | null>
  getJobByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<ProvisioningJobRecord | null>
  latestCompletedUpgradeJob(
    workspaceId: string
  ): Promise<ProvisioningJobRecord | null>
  markJobRunning(jobId: string): Promise<void>
  reserveUpgrade(input: {
    workspaceId: string
    idempotencyKey: string
    region: string
  }): Promise<{ registry: TenantRegistryRecord; job: ProvisioningJobRecord }>
  saveProject(input: {
    workspaceId: string
    neonProjectId: string
    neonBranchId: string
    region: string
    connectionStringEncrypted: string
    databaseName: string
    roleName: string
  }): Promise<void>
  recordSchemaVersion(
    workspaceId: string,
    schemaVersion: number
  ): Promise<void>
  recordStep(
    jobId: string,
    step: string,
    status: "completed" | "failed",
    detail?: Record<string, unknown>
  ): Promise<void>
  completeUpgrade(input: { jobId: string; workspaceId: string }): Promise<void>
  failUpgrade(input: {
    jobId: string
    workspaceId: string
    step: string
    code: string
    detail: string
  }): Promise<void>
  reserveDowngrade(input: {
    workspaceId: string
    idempotencyKey: string
  }): Promise<{ registry: TenantRegistryRecord; job: ProvisioningJobRecord }>
  completeDowngrade(input: {
    jobId: string
    workspaceId: string
    retainedUntil: string
  }): Promise<void>
  failDowngrade(input: {
    jobId: string
    workspaceId: string
    step: string
    code: string
    detail: string
  }): Promise<void>
  markRetained(input: {
    workspaceId: string
    retainedUntil: string
  }): Promise<void>
  clearRetainedProject(workspaceId: string): Promise<void>
  deleteSharedBusinessRows(workspaceId: string): Promise<Record<string, number>>
  listJobs(workspaceId: string): Promise<ProvisioningJobRecord[]>
}

type RegistryRow = {
  workspace_id: string
  storage_mode: string
  status: string
  neon_project_id: string | null
  neon_branch_id: string | null
  region: string | null
  connection_string_encrypted: string | null
  schema_version: number | string | null
  provisioned_at: unknown
  retained_until: unknown
  last_error: string | null
}

type JobRow = {
  id: string
  workspace_id: string
  kind: string
  idempotency_key: string
  status: string
  current_step: string | null
  steps: unknown
  attempts: number | string | null
  error_code: string | null
  error_detail: string | null
  created_at: unknown
  completed_at: unknown
}

function mapRegistry(row: RegistryRow): TenantRegistryRecord {
  return {
    workspaceId: row.workspace_id,
    storageMode: row.storage_mode === "DEDICATED" ? "DEDICATED" : "SHARED",
    status: row.status as TenantStatus,
    neonProjectId: row.neon_project_id,
    neonBranchId: row.neon_branch_id,
    region: row.region,
    connectionStringEncrypted: row.connection_string_encrypted,
    schemaVersion: toNumberOrNull(row.schema_version) ?? 1,
    provisionedAt: toIsoStringOrNull(row.provisioned_at),
    retainedUntil: toIsoStringOrNull(row.retained_until),
    lastError: row.last_error,
  }
}

function parseSteps(raw: unknown): Record<string, ProvisioningJobStep> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw)
      return parseSteps(parsed)
    } catch {
      return {}
    }
  }
  if (typeof raw !== "object" || raw === null) return {}
  return raw as Record<string, ProvisioningJobStep>
}

function mapJob(row: JobRow): ProvisioningJobRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    kind: row.kind as ProvisioningJobRecord["kind"],
    idempotencyKey: row.idempotency_key,
    status: row.status as ProvisioningJobRecord["status"],
    currentStep: row.current_step,
    steps: parseSteps(row.steps),
    attempts: toNumberOrNull(row.attempts) ?? 0,
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    createdAt: toIsoString(row.created_at),
    completedAt: toIsoStringOrNull(row.completed_at),
  }
}

const REGISTRY_SELECT = `select workspace_id, storage_mode::text as storage_mode,
       status, neon_project_id, neon_branch_id, region,
       connection_string_encrypted, schema_version, provisioned_at,
       retained_until, last_error
from public.tenant_databases`

const JOB_SELECT = `select id, workspace_id, kind, idempotency_key, status,
       current_step, steps, attempts, error_code, error_detail,
       created_at, completed_at
from public.provisioning_jobs`

export function createSqlProvisioningRepository(options: {
  withServiceTransaction: <T>(
    fn: (client: QueryClient) => Promise<T>
  ) => Promise<T>
}): ProvisioningRepository {
  const { withServiceTransaction } = options

  async function readRegistry(
    client: QueryClient,
    workspaceId: string
  ): Promise<TenantRegistryRecord | null> {
    const row = await queryOne<RegistryRow>(
      client,
      `${REGISTRY_SELECT} where workspace_id = $1`,
      [workspaceId]
    )
    return row ? mapRegistry(row) : null
  }

  async function readJob(
    client: QueryClient,
    workspaceId: string,
    idempotencyKey: string
  ): Promise<ProvisioningJobRecord | null> {
    const row = await queryOne<JobRow>(
      client,
      `${JOB_SELECT} where workspace_id = $1 and idempotency_key = $2`,
      [workspaceId, idempotencyKey]
    )
    return row ? mapJob(row) : null
  }

  async function ensureRegistryForUpgrade(
    client: QueryClient,
    workspaceId: string
  ): Promise<void> {
    await query(
      client,
      `insert into public.tenant_databases
         (workspace_id, storage_mode, provisioning_status, status)
       values ($1, 'SHARED', 'REQUESTED', 'provisioning')
       on conflict (workspace_id) do update
       set status = case
             when public.tenant_databases.storage_mode = 'DEDICATED'
              and public.tenant_databases.status = 'active'
               then public.tenant_databases.status
             else 'provisioning'
           end,
           provisioning_status = case
             when public.tenant_databases.storage_mode = 'DEDICATED'
              and public.tenant_databases.status = 'active'
               then public.tenant_databases.provisioning_status
             else 'PROVISIONING'
           end,
           last_error = case
             when public.tenant_databases.storage_mode = 'DEDICATED'
              and public.tenant_databases.status = 'active'
               then public.tenant_databases.last_error
             else null
           end`,
      [workspaceId]
    )
  }

  async function insertJob(
    client: QueryClient,
    input: {
      workspaceId: string
      kind: ProvisioningJobRecord["kind"]
      idempotencyKey: string
    }
  ): Promise<void> {
    await query(
      client,
      `insert into public.provisioning_jobs
         (workspace_id, kind, idempotency_key, status, steps, requested_by)
       values ($1, $2, $3, 'pending', '{}'::jsonb,
               (select public.app_current_user_id()))
       on conflict (workspace_id, idempotency_key) do nothing`,
      [input.workspaceId, input.kind, input.idempotencyKey]
    )
  }

  return {
    async getWorkspacePlan(workspaceId) {
      return withServiceTransaction(async (client) => {
        const row = await queryOne<{
          plan_key: string
          status: string
          current_period_start: unknown
          current_period_end: unknown
        }>(
          client,
          `select p.key as plan_key, s.status::text as status,
                  s.current_period_start, s.current_period_end
           from public.subscriptions s
           join public.plan_versions pv on pv.id = s.plan_version_id
           join public.plans p on p.id = pv.plan_id
           where s.workspace_id = $1
           order by s.created_at desc
           limit 1`,
          [workspaceId]
        )
        if (!row) return null
        return {
          planKey: row.plan_key,
          status: row.status,
          currentPeriodStart: toIsoString(row.current_period_start),
          currentPeriodEnd: toIsoString(row.current_period_end),
        }
      })
    },

    async getRegistry(workspaceId) {
      return withServiceTransaction((client) =>
        readRegistry(client, workspaceId)
      )
    },

    async getJobByIdempotencyKey(workspaceId, idempotencyKey) {
      return withServiceTransaction((client) =>
        readJob(client, workspaceId, idempotencyKey)
      )
    },

    async latestCompletedUpgradeJob(workspaceId) {
      return withServiceTransaction(async (client) => {
        const row = await queryOne<JobRow>(
          client,
          `${JOB_SELECT}
           where workspace_id = $1 and kind = 'upgrade' and status = 'completed'
           order by completed_at desc nulls last, created_at desc
           limit 1`,
          [workspaceId]
        )
        return row ? mapJob(row) : null
      })
    },

    async markJobRunning(jobId) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.provisioning_jobs
           set status = 'running',
               attempts = attempts + 1,
               error_code = null,
               error_detail = null
           where id = $1 and status in ('pending', 'failed')`,
          [jobId]
        )
      })
    },

    async reserveUpgrade(input) {
      return withServiceTransaction(async (client) => {
        await query(client, "select pg_advisory_xact_lock(hashtext($1))", [
          `tenant-provision:${input.workspaceId}`,
        ])
        await ensureRegistryForUpgrade(client, input.workspaceId)
        await query(
          client,
          `update public.tenant_databases
           set region = coalesce(region, $2)
           where workspace_id = $1`,
          [input.workspaceId, input.region]
        )
        await insertJob(client, {
          workspaceId: input.workspaceId,
          kind: "upgrade",
          idempotencyKey: input.idempotencyKey,
        })
        const [registry, job] = await Promise.all([
          readRegistry(client, input.workspaceId),
          readJob(client, input.workspaceId, input.idempotencyKey),
        ])
        if (!registry || !job) {
          throw new Error("Could not reserve tenant provisioning state")
        }
        return { registry, job }
      })
    },

    async saveProject(input) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.tenant_databases
           set neon_project_id = $2,
               neon_branch_id = $3,
               region = $4,
               connection_string_encrypted = $5,
               provider_project_ref = $2,
               provider_database_name = $6,
               runtime_role = $7
           where workspace_id = $1`,
          [
            input.workspaceId,
            input.neonProjectId,
            input.neonBranchId,
            input.region,
            input.connectionStringEncrypted,
            input.databaseName,
            input.roleName,
          ]
        )
      })
    },

    async recordSchemaVersion(workspaceId, schemaVersion) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.tenant_databases
           set schema_version = $2, last_migrated_at = now()
           where workspace_id = $1`,
          [workspaceId, schemaVersion]
        )
      })
    },

    async recordStep(jobId, step, status, detail) {
      await withServiceTransaction(async (client) => {
        const payload = JSON.stringify({
          status,
          at: new Date().toISOString(),
          ...(detail ? { detail } : {}),
        })
        await query(
          client,
          `update public.provisioning_jobs
           set current_step = $2,
               steps = jsonb_set(coalesce(steps, '{}'::jsonb), array[$2], $3::jsonb, true)
           where id = $1`,
          [jobId, step, payload]
        )
      })
    },

    async completeUpgrade(input) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.provisioning_jobs
           set status = 'completed', current_step = 'activate',
               completed_at = now(), error_code = null, error_detail = null
           where id = $1`,
          [input.jobId]
        )
        await query(
          client,
          `update public.tenant_databases
           set storage_mode = 'DEDICATED',
               status = 'active',
               provisioning_status = 'READY',
               provisioned_at = coalesce(provisioned_at, now()),
               last_verified_at = now(),
               retained_until = null,
               last_error = null
           where workspace_id = $1`,
          [input.workspaceId]
        )
        await query(
          client,
          `insert into public.platform_audit_log
             (actor_id, actor_email, action, target_type, target_id, details)
           values (public.app_current_user_id(), public.app_current_email(),
                   'tenant.provisioned', 'workspace', $1,
                   jsonb_build_object('jobId', $2::text))`,
          [input.workspaceId, input.jobId]
        )
      })
    },

    async failUpgrade(input) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.provisioning_jobs
           set status = 'failed', current_step = $2,
               error_code = $3, error_detail = $4
           where id = $1`,
          [input.jobId, input.step, input.code, input.detail]
        )
        await query(
          client,
          `update public.tenant_databases
           set status = 'failed',
               provisioning_status = 'FAILED',
               last_error = $2
           where workspace_id = $1 and storage_mode = 'SHARED'`,
          [input.workspaceId, input.detail]
        )
      })
    },

    async reserveDowngrade(input) {
      return withServiceTransaction(async (client) => {
        await query(client, "select pg_advisory_xact_lock(hashtext($1))", [
          `tenant-provision:${input.workspaceId}`,
        ])
        await query(
          client,
          `update public.tenant_databases
           set status = 'migrating', provisioning_status = 'MIGRATING'
           where workspace_id = $1 and storage_mode = 'DEDICATED'`,
          [input.workspaceId]
        )
        await insertJob(client, {
          workspaceId: input.workspaceId,
          kind: "downgrade",
          idempotencyKey: input.idempotencyKey,
        })
        const [registry, job] = await Promise.all([
          readRegistry(client, input.workspaceId),
          readJob(client, input.workspaceId, input.idempotencyKey),
        ])
        if (!registry || !job) {
          throw new Error("Could not reserve tenant downgrade state")
        }
        return { registry, job }
      })
    },

    async completeDowngrade(input) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.provisioning_jobs
           set status = 'completed', current_step = 'activate_shared',
               completed_at = now(), error_code = null, error_detail = null
           where id = $1`,
          [input.jobId]
        )
        await query(
          client,
          `update public.tenant_databases
           set storage_mode = 'SHARED',
               status = 'retained',
               provisioning_status = 'READY',
               retained_until = $2,
               last_verified_at = now(),
               last_error = null
           where workspace_id = $1`,
          [input.workspaceId, input.retainedUntil]
        )
        await query(
          client,
          `insert into public.platform_audit_log
             (actor_id, actor_email, action, target_type, target_id, details)
           values (public.app_current_user_id(), public.app_current_email(),
                   'tenant.downgraded', 'workspace', $1,
                   jsonb_build_object('jobId', $2::text, 'retainedUntil', $3::text))`,
          [input.workspaceId, input.jobId, input.retainedUntil]
        )
      })
    },

    async failDowngrade(input) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.provisioning_jobs
           set status = 'failed', current_step = $2,
               error_code = $3, error_detail = $4
           where id = $1`,
          [input.jobId, input.step, input.code, input.detail]
        )
        await query(
          client,
          `update public.tenant_databases
           set status = 'failed',
               provisioning_status = 'FAILED',
               last_error = $2
           where workspace_id = $1 and storage_mode = 'DEDICATED'`,
          [input.workspaceId, input.detail]
        )
      })
    },

    async markRetained(input) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.tenant_databases
           set status = 'retained', retained_until = $2
           where workspace_id = $1`,
          [input.workspaceId, input.retainedUntil]
        )
      })
    },

    async clearRetainedProject(workspaceId) {
      await withServiceTransaction(async (client) => {
        await query(
          client,
          `update public.tenant_databases
           set storage_mode = 'SHARED',
               status = 'active',
               provisioning_status = 'READY',
               neon_project_id = null,
               neon_branch_id = null,
               connection_string_encrypted = null,
               provider_project_ref = null,
               provider_database_name = null,
               runtime_role = null,
               provisioned_at = null,
               retained_until = null,
               last_verified_at = null,
               last_migrated_at = null,
               schema_version = 1,
               last_error = null
           where workspace_id = $1`,
          [workspaceId]
        )
      })
    },

    async deleteSharedBusinessRows(workspaceId) {
      return withServiceTransaction((client) =>
        purgeBusinessRows(client, workspaceId)
      )
    },

    async listJobs(workspaceId) {
      return withServiceTransaction(async (client) => {
        const rows = await query<JobRow>(
          client,
          `${JOB_SELECT}
           where workspace_id = $1
           order by created_at desc
           limit 20`,
          [workspaceId]
        )
        return rows.map(mapJob)
      })
    },
  }
}
