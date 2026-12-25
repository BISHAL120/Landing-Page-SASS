import { Client } from "pg"

import { withControlPlaneTransaction } from "../db/tenant"
import { transactionWithContext } from "../db/tenant"
import type { QueryClient } from "../db/query"
import { safeErrorMessage } from "../observability/redact"

import {
  copyBusinessRows,
  exportBusinessRows,
  verifyBusinessCopy,
} from "./business-data"
import {
  decryptTenantConnectionString,
  encryptTenantConnectionString,
} from "./connection-crypto"
import {
  NeonApiError,
  neonClientFromEnv,
  neonProjectLimitFromEnv,
  neonRegionFromEnv,
  type NeonProject,
  type NeonProvisioningApi,
} from "./neon-api"
import {
  createSqlProvisioningRepository,
  type ProvisioningJobRecord,
  type ProvisioningRepository,
  type TenantRegistryRecord,
} from "./provisioning-repository"
import { runTenantMigrations } from "./tenant-migrations"
import type { MigrationFile } from "../db/migrations"

export const UPGRADE_STEPS = [
  "entitlement_check",
  "cap_check",
  "reserve_row",
  "neon_create",
  "migrate_schema",
  "copy_rows",
  "verify",
  "activate",
] as const

export const DOWNGRADE_STEPS = [
  "eligibility_check",
  "reserve_row",
  "reverse_copy",
  "verify",
  "activate_shared",
] as const

const DEFAULT_RETENTION_DAYS = 30
const DEFAULT_PURGE_GRACE_DAYS = 7
const DEFAULT_COPY_BATCH_SIZE = 500

export type TenantConnection = {
  client: QueryClient
  close(): Promise<void>
}

export type OpenTenantConnection = (
  connectionString: string,
  options: { readOnly: boolean }
) => Promise<TenantConnection>

export type TenantDataMover = {
  migrate(
    tenantClient: QueryClient,
    workspaceId: string
  ): Promise<{ schemaVersion: number }>
  copyToTenant(
    sharedClient: QueryClient,
    tenantClient: QueryClient,
    workspaceId: string
  ): Promise<void>
  verifyOnTenant(
    sharedClient: QueryClient,
    tenantClient: QueryClient,
    workspaceId: string
  ): Promise<{ ok: boolean; tables: unknown[] }>
  copyToShared(
    sharedClient: QueryClient,
    tenantClient: QueryClient,
    workspaceId: string
  ): Promise<void>
  verifyOnShared(
    sharedClient: QueryClient,
    tenantClient: QueryClient,
    workspaceId: string
  ): Promise<{ ok: boolean; tables: unknown[] }>
}

export type ProvisioningDeps = {
  repository: ProvisioningRepository
  neon: NeonProvisioningApi
  withSharedServiceTransaction: <T>(
    fn: (client: QueryClient) => Promise<T>
  ) => Promise<T>
  openTenantConnection: OpenTenantConnection
  dataMover?: TenantDataMover
  now?: () => Date
  projectLimit?: number
  retentionDays?: number
  purgeGraceDays?: number
  copyBatchSize?: number
  region?: string
}

export type ProvisioningResult = {
  ok: boolean
  outcome: string
  workspaceId: string
  code?: string
  message?: string
  step?: string
  jobId?: string | null
  projectId?: string | null
  steps?: string[]
  retainedUntil?: string | null
}

class ProvisioningStepError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "ProvisioningStepError"
    this.code = code
  }
}

export function premiumPlanKeysFromEnv(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const raw = env.PREMIUM_TENANT_PLAN_KEYS?.trim()
  return (raw ? raw.split(",") : ["PREMIUM"])
    .map((key) => key.trim().toUpperCase())
    .filter(Boolean)
}

export function isPremiumPlanKey(
  planKey: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return premiumPlanKeysFromEnv(env).includes(planKey.toUpperCase())
}

export function isPremiumEntitled(
  plan: { planKey: string; status: string } | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!plan) return false
  if (!isPremiumPlanKey(plan.planKey, env)) return false
  return plan.status === "ACTIVE" || plan.status === "TRIALING"
}

function retentionDaysFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.TENANT_DB_RETENTION_DAYS)
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_RETENTION_DAYS
}

function purgeGraceDaysFromEnv(
  env: NodeJS.ProcessEnv = process.env
): number {
  const parsed = Number(env.TENANT_DB_PURGE_GRACE_DAYS)
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_PURGE_GRACE_DAYS
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000)
}

function sanitizeError(error: unknown, connectionString?: string): string {
  let message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown error"

  if (connectionString) {
    message = message.replaceAll(connectionString, "[tenant-connection-string]")
  }

  message = message.replace(
    /postgres(?:ql)?:\/\/[^\s"'<>]+/gi,
    "[connection-uri]"
  )

  return safeErrorMessage(message)
}

function errorCodeFor(error: unknown, fallback: string): string {
  if (error instanceof ProvisioningStepError) return error.code
  if (error instanceof NeonApiError) return error.code
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return (error as { code: string }).code
  }
  return fallback
}

function defaultDataMover(options: {
  batchSize?: number
  files?: MigrationFile[]
} = {}): TenantDataMover {
  const batchSize = options.batchSize ?? DEFAULT_COPY_BATCH_SIZE

  return {
    async migrate(tenantClient) {
      const result = await runTenantMigrations(tenantClient, {
        files: options.files,
      })
      return { schemaVersion: result.schemaVersion }
    },
    async copyToTenant(sharedClient, tenantClient, workspaceId) {
      await copyBusinessRows({
        sourceClient: sharedClient,
        targetClient: tenantClient,
        workspaceId,
        batchSize,
      })
    },
    async verifyOnTenant(sharedClient, tenantClient, workspaceId) {
      return verifyBusinessCopy({
        sourceClient: sharedClient,
        targetClient: tenantClient,
        workspaceId,
      })
    },
    async copyToShared(sharedClient, tenantClient, workspaceId) {
      await copyBusinessRows({
        sourceClient: tenantClient,
        targetClient: sharedClient,
        workspaceId,
        batchSize,
      })
    },
    async verifyOnShared(sharedClient, tenantClient, workspaceId) {
      return verifyBusinessCopy({
        sourceClient: tenantClient,
        targetClient: sharedClient,
        workspaceId,
      })
    },
  }
}

export function createPgTenantConnectionOpener(): OpenTenantConnection {
  return async (connectionString, options) => {
    const client = new Client({
      connectionString,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 120_000,
      application_name: "bikry-tenant-provision",
      ...(options.readOnly
        ? { options: "-c default_transaction_read_only=on" }
        : {}),
    })
    await client.connect()

    return {
      client: {
        async query(text, params) {
          const result = await client.query(text, params as unknown[])
          return { rows: result.rows as unknown[] }
        },
      },
      close: async () => {
        await client.end()
      },
    }
  }
}

export function createDefaultTenantDataMover(options: {
  batchSize?: number
  files?: MigrationFile[]
} = {}): TenantDataMover {
  return defaultDataMover(options)
}

function deterministicProjectName(workspaceId: string): string {
  return `bikry-tenant-${workspaceId}`
}

async function completeStep(
  deps: ProvisioningDeps,
  job: ProvisioningJobRecord,
  step: string,
  completedSteps: string[],
  detail?: Record<string, unknown>
): Promise<void> {
  if (job.steps[step]?.status === "completed") {
    completedSteps.push(step)
    return
  }
  await deps.repository.recordStep(job.id, step, "completed", detail)
  job.steps[step] = {
    status: "completed",
    at: (deps.now?.() ?? new Date()).toISOString(),
    ...(detail ? { detail } : {}),
  }
  completedSteps.push(step)
}

function capReachedResult(
  limit: number,
  current: number,
  workspaceId: string
): ProvisioningResult {
  return {
    ok: false,
    outcome: "cap_reached",
    workspaceId,
    code: "cap_reached",
    step: "cap_check",
    message:
      `Neon project limit reached (${current} of ${limit}). ` +
      "Upgrade the Neon plan or delete a retained tenant project before provisioning another premium tenant.",
  }
}

export async function provisionPremiumTenant(
  input: { workspaceId: string; idempotencyKey?: string },
  deps: ProvisioningDeps
): Promise<ProvisioningResult> {
  const { workspaceId } = input
  const region = deps.region ?? neonRegionFromEnv()
  const projectLimit = deps.projectLimit ?? neonProjectLimitFromEnv()
  const mover =
    deps.dataMover ??
    defaultDataMover({ batchSize: deps.copyBatchSize })

  let plan
  try {
    plan = await deps.repository.getWorkspacePlan(workspaceId)
  } catch (error) {
    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      code: "plan_lookup_failed",
      message: sanitizeError(error),
      step: "entitlement_check",
    }
  }

  if (!isPremiumEntitled(plan)) {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId,
      code: "not_premium_plan",
      step: "entitlement_check",
      message:
        "Isolated tenant database provisioning is only available on an active Premium plan.",
    }
  }

  const idempotencyKey =
    input.idempotencyKey ??
    `upgrade:${workspaceId}:${plan!.planKey}:${plan!.currentPeriodStart}`

  let registry: TenantRegistryRecord | null
  let existingJob: ProvisioningJobRecord | null
  try {
    ;[registry, existingJob] = await Promise.all([
      deps.repository.getRegistry(workspaceId),
      deps.repository.getJobByIdempotencyKey(workspaceId, idempotencyKey),
    ])
  } catch (error) {
    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      code: "registry_lookup_failed",
      message: sanitizeError(error),
      step: "entitlement_check",
    }
  }

  if (registry?.storageMode === "DEDICATED" && registry.status === "active") {
    return {
      ok: true,
      outcome: "already_provisioned",
      workspaceId,
      jobId: existingJob?.id ?? null,
      projectId: registry.neonProjectId,
      steps: [],
    }
  }

  if (existingJob?.status === "completed") {
    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      code: "idempotency_conflict",
      step: "reserve_row",
      jobId: existingJob.id,
      message:
        "This provisioning request already completed but the workspace is no longer routed to dedicated storage.",
    }
  }

  let projectsCache: NeonProject[] | null = null
  const listProjects = async (): Promise<NeonProject[]> => {
    if (!projectsCache) {
      projectsCache = await deps.neon.listProjects()
    }
    return projectsCache
  }

  try {
    if (
      !registry?.neonProjectId &&
      existingJob?.steps.cap_check?.status !== "completed"
    ) {
      const projects = await listProjects()
      if (projects.length >= projectLimit) {
        return capReachedResult(projectLimit, projects.length, workspaceId)
      }
    }
  } catch (error) {
    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      code: errorCodeFor(error, "cap_check_failed"),
      step: "cap_check",
      message: sanitizeError(error),
    }
  }

  let job: ProvisioningJobRecord | null = null
  let currentStep = "reserve_row"
  let tenantConnection: TenantConnection | null = null
  let tenantConnectionString: string | null = null
  const completedSteps: string[] = []

  try {
    const reserved = await deps.repository.reserveUpgrade({
      workspaceId,
      idempotencyKey,
      region,
    })
    registry = reserved.registry
    job = reserved.job

    if (registry.storageMode === "DEDICATED" && registry.status === "active") {
      return {
        ok: true,
        outcome: "already_provisioned",
        workspaceId,
        jobId: job.id,
        projectId: registry.neonProjectId,
        steps: [],
      }
    }

    await deps.repository.markJobRunning(job.id)

    await completeStep(deps, job, "entitlement_check", completedSteps, {
      planKey: plan!.planKey,
      periodStart: plan!.currentPeriodStart,
    })

    const projectCount =
      registry.neonProjectId || job.steps.cap_check?.status === "completed"
        ? null
        : (await listProjects()).length
    await completeStep(deps, job, "cap_check", completedSteps, {
      limited: projectCount !== null,
      ...(projectCount !== null
        ? { projectCount, projectLimit }
        : { reusedProject: true }),
    })

    currentStep = "reserve_row"
    await completeStep(deps, job, "reserve_row", completedSteps, {
      idempotencyKey,
    })

    currentStep = "neon_create"
    if (registry.neonProjectId && registry.connectionStringEncrypted) {
      await completeStep(deps, job, "neon_create", completedSteps, {
        reused: true,
        projectId: registry.neonProjectId,
      })
    } else {
      let projectId = registry.neonProjectId
      let connection: {
        connectionUri: string
        branchId: string
        databaseName: string
        roleName: string
        region?: string
      }

      if (projectId) {
        const resolved = await deps.neon.resolveProjectConnection(projectId)
        connection = {
          connectionUri: resolved.connectionUri,
          branchId: resolved.branchId,
          databaseName: resolved.databaseName,
          roleName: resolved.roleName,
        }
      } else {
        const name = deterministicProjectName(workspaceId)
        const projects = await listProjects()
        const existing = projects.find((project) => project.name === name)

        if (existing) {
          projectId = existing.id
          const resolved = await deps.neon.resolveProjectConnection(existing.id)
          connection = {
            connectionUri: resolved.connectionUri,
            branchId: resolved.branchId,
            databaseName: resolved.databaseName,
            roleName: resolved.roleName,
          }
        } else {
          const created = await deps.neon.createProject({
            name,
            regionId: region,
          })
          projectId = created.project.id
          connection = {
            connectionUri: created.connectionUri,
            branchId: created.branchId,
            databaseName: created.databaseName,
            roleName: created.roleName,
          }
        }
      }

      tenantConnectionString = connection.connectionUri
      const encrypted = encryptTenantConnectionString(
        connection.connectionUri,
        workspaceId
      )

      await deps.repository.saveProject({
        workspaceId,
        neonProjectId: projectId!,
        neonBranchId: connection.branchId,
        region,
        connectionStringEncrypted: encrypted,
        databaseName: connection.databaseName,
        roleName: connection.roleName,
      })
      registry = {
        ...registry,
        neonProjectId: projectId,
        neonBranchId: connection.branchId,
        region,
        connectionStringEncrypted: encrypted,
      }
      await completeStep(deps, job, "neon_create", completedSteps, {
        projectId,
        branchId: connection.branchId,
        region,
      })
    }

    if (!tenantConnectionString) {
      if (!registry.connectionStringEncrypted) {
        throw new ProvisioningStepError(
          "missing_connection_string",
          "Tenant database credentials are missing."
        )
      }
      tenantConnectionString = decryptTenantConnectionString(
        registry.connectionStringEncrypted,
        workspaceId
      )
    }

    currentStep = "migrate_schema"
    tenantConnection = await deps.openTenantConnection(tenantConnectionString, {
      readOnly: false,
    })

    if (job.steps.migrate_schema?.status !== "completed") {
      const migration = await mover.migrate(tenantConnection.client, workspaceId)
      await deps.repository.recordSchemaVersion(
        workspaceId,
        migration.schemaVersion
      )
      await completeStep(deps, job, "migrate_schema", completedSteps, {
        schemaVersion: migration.schemaVersion,
      })
    } else {
      completedSteps.push("migrate_schema")
    }

    currentStep = "copy_rows"
    if (job.steps.copy_rows?.status !== "completed") {
      await deps.withSharedServiceTransaction(async (sharedClient) => {
        await transactionWithContext(
          tenantConnection!.client,
          { workspaceId, actor: "service" },
          async (tenantClient) => {
            await mover.copyToTenant(sharedClient, tenantClient, workspaceId)
          }
        )
      })
      await completeStep(deps, job, "copy_rows", completedSteps)
    } else {
      completedSteps.push("copy_rows")
    }

    currentStep = "verify"
    if (job.steps.verify?.status !== "completed") {
      const verification = await deps.withSharedServiceTransaction(
        async (sharedClient) => {
          return transactionWithContext(
            tenantConnection!.client,
            { workspaceId, actor: "service" },
            async (tenantClient) =>
              mover.verifyOnTenant(sharedClient, tenantClient, workspaceId)
          )
        }
      )
      if (!verification.ok) {
        throw new ProvisioningStepError(
          "verification_failed",
          "Copied tenant rows failed count/checksum verification."
        )
      }
      await completeStep(deps, job, "verify", completedSteps, {
        tables: verification.tables.length,
      })
    } else {
      completedSteps.push("verify")
    }

    currentStep = "activate"
    await completeStep(deps, job, "activate", completedSteps, {
      storageMode: "DEDICATED",
      status: "active",
    })
    await deps.repository.completeUpgrade({ jobId: job.id, workspaceId })

    return {
      ok: true,
      outcome: "provisioned",
      workspaceId,
      jobId: job.id,
      projectId: registry.neonProjectId,
      steps: completedSteps,
    }
  } catch (error) {
    const code = errorCodeFor(error, `${currentStep}_failed`)
    const detail = sanitizeError(error, tenantConnectionString ?? undefined)

    if (job) {
      try {
        await deps.repository.recordStep(job.id, currentStep, "failed", {
          code,
        })
      } catch {
        // Preserve the original failure.
      }
      try {
        await deps.repository.failUpgrade({
          jobId: job.id,
          workspaceId,
          step: currentStep,
          code,
          detail,
        })
      } catch {
        // Preserve the original failure.
      }
    }

    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      jobId: job?.id ?? null,
      code,
      message: detail,
      step: currentStep,
      steps: completedSteps,
    }
  } finally {
    if (tenantConnection) {
      await tenantConnection.close().catch(() => {})
    }
  }
}

function downgradeIdempotencyKey(
  workspaceId: string,
  plan: { planKey: string; currentPeriodStart: string } | null
): string {
  return `downgrade:${workspaceId}:${plan?.planKey ?? "none"}:${
    plan?.currentPeriodStart ?? "none"
  }`
}

export async function downgradePremiumTenant(
  input: {
    workspaceId: string
    idempotencyKey?: string
    force?: boolean
  },
  deps: ProvisioningDeps
): Promise<ProvisioningResult> {
  const { workspaceId } = input
  const now = deps.now ?? (() => new Date())
  const retentionDays = deps.retentionDays ?? retentionDaysFromEnv()
  const mover =
    deps.dataMover ?? defaultDataMover({ batchSize: deps.copyBatchSize })

  let plan
  try {
    plan = await deps.repository.getWorkspacePlan(workspaceId)
  } catch (error) {
    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      code: "plan_lookup_failed",
      message: sanitizeError(error),
      step: "eligibility_check",
    }
  }

  if (isPremiumEntitled(plan) && input.force !== true) {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId,
      code: "still_premium",
      step: "eligibility_check",
      message:
        "The workspace is still on an active Premium plan. Cancel or change the plan, or pass an explicit operator override.",
    }
  }

  const idempotencyKey =
    input.idempotencyKey ?? downgradeIdempotencyKey(workspaceId, plan)

  let registry: TenantRegistryRecord | null
  let existingJob: ProvisioningJobRecord | null
  try {
    ;[registry, existingJob] = await Promise.all([
      deps.repository.getRegistry(workspaceId),
      deps.repository.getJobByIdempotencyKey(workspaceId, idempotencyKey),
    ])
  } catch (error) {
    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      code: "registry_lookup_failed",
      message: sanitizeError(error),
      step: "eligibility_check",
    }
  }

  if (!registry || registry.storageMode !== "DEDICATED") {
    if (registry?.status === "retained") {
      return {
        ok: true,
        outcome: "already_downgraded",
        workspaceId,
        jobId: existingJob?.id ?? null,
        projectId: registry.neonProjectId,
        retainedUntil: registry.retainedUntil,
        steps: [],
      }
    }
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId,
      code: "not_dedicated",
      step: "eligibility_check",
      message: "This workspace is not routed to a dedicated tenant database.",
    }
  }

  if (existingJob?.status === "completed") {
    return {
      ok: true,
      outcome: "already_downgraded",
      workspaceId,
      jobId: existingJob.id,
      projectId: registry.neonProjectId,
      retainedUntil: registry.retainedUntil,
      steps: [],
    }
  }

  let job: ProvisioningJobRecord | null = null
  let currentStep = "reserve_row"
  let tenantConnection: TenantConnection | null = null
  let tenantConnectionString: string | null = null
  const completedSteps: string[] = []

  try {
    if (!registry.connectionStringEncrypted) {
      return {
        ok: false,
        outcome: "failed",
        workspaceId,
        code: "missing_connection_string",
        step: "eligibility_check",
        message: "The dedicated tenant credentials are missing.",
      }
    }

    const reserved = await deps.repository.reserveDowngrade({
      workspaceId,
      idempotencyKey,
    })
    registry = reserved.registry
    job = reserved.job

    await deps.repository.markJobRunning(job.id)

    await completeStep(deps, job, "eligibility_check", completedSteps, {
      planKey: plan?.planKey ?? null,
    })
    await completeStep(deps, job, "reserve_row", completedSteps, {
      idempotencyKey,
    })

    tenantConnectionString = decryptTenantConnectionString(
      registry.connectionStringEncrypted!,
      workspaceId
    )
    tenantConnection = await deps.openTenantConnection(tenantConnectionString, {
      readOnly: true,
    })

    currentStep = "reverse_copy"
    if (job.steps.reverse_copy?.status !== "completed") {
      await deps.withSharedServiceTransaction(async (sharedClient) => {
        await mover.copyToShared(
          sharedClient,
          tenantConnection!.client,
          workspaceId
        )
      })
      await completeStep(deps, job, "reverse_copy", completedSteps)
    } else {
      completedSteps.push("reverse_copy")
    }

    currentStep = "verify"
    if (job.steps.verify?.status !== "completed") {
      const verification = await deps.withSharedServiceTransaction(
        async (sharedClient) =>
          mover.verifyOnShared(
            sharedClient,
            tenantConnection!.client,
            workspaceId
          )
      )
      if (!verification.ok) {
        throw new ProvisioningStepError(
          "verification_failed",
          "Reverse-copied tenant rows failed count/checksum verification."
        )
      }
      await completeStep(deps, job, "verify", completedSteps, {
        tables: verification.tables.length,
      })
    } else {
      completedSteps.push("verify")
    }

    currentStep = "activate_shared"
    const retainedUntil = addDays(now(), retentionDays).toISOString()
    await completeStep(deps, job, "activate_shared", completedSteps, {
      storageMode: "SHARED",
      retainedUntil,
    })
    await deps.repository.completeDowngrade({
      jobId: job.id,
      workspaceId,
      retainedUntil,
    })

    return {
      ok: true,
      outcome: "downgraded",
      workspaceId,
      jobId: job.id,
      projectId: registry.neonProjectId,
      retainedUntil,
      steps: completedSteps,
    }
  } catch (error) {
    const code = errorCodeFor(error, `${currentStep}_failed`)
    const detail = sanitizeError(error, tenantConnectionString ?? undefined)

    if (job) {
      try {
        await deps.repository.recordStep(job.id, currentStep, "failed", {
          code,
        })
      } catch {
        // Preserve the original failure.
      }
      try {
        await deps.repository.failDowngrade({
          jobId: job.id,
          workspaceId,
          step: currentStep,
          code,
          detail,
        })
      } catch {
        // Preserve the original failure.
      }
    }

    return {
      ok: false,
      outcome: "failed",
      workspaceId,
      jobId: job?.id ?? null,
      code,
      message: detail,
      step: currentStep,
      steps: completedSteps,
    }
  } finally {
    if (tenantConnection) {
      await tenantConnection.close().catch(() => {})
    }
  }
}

export async function retainPremiumTenant(
  input: { workspaceId: string; retentionDays?: number },
  deps: ProvisioningDeps
): Promise<ProvisioningResult> {
  const now = deps.now ?? (() => new Date())
  const days = input.retentionDays ?? deps.retentionDays ?? retentionDaysFromEnv()
  const registry = await deps.repository.getRegistry(input.workspaceId)

  if (!registry) {
    return {
      ok: false,
      outcome: "not_found",
      workspaceId: input.workspaceId,
      code: "registry_missing",
      message: "No tenant registry row exists for this workspace.",
    }
  }

  if (registry.storageMode !== "DEDICATED" && registry.status !== "retained") {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "not_dedicated",
      message: "Only a dedicated tenant database can enter read-only retention.",
    }
  }

  const retainedUntil = addDays(now(), days).toISOString()
  await deps.repository.markRetained({
    workspaceId: input.workspaceId,
    retainedUntil,
  })

  return {
    ok: true,
    outcome: "retained",
    workspaceId: input.workspaceId,
    projectId: registry.neonProjectId,
    retainedUntil,
  }
}

export async function deleteRetainedTenantDatabase(
  input: {
    workspaceId: string
    confirm: boolean
    reason: string
  },
  deps: ProvisioningDeps
): Promise<ProvisioningResult> {
  const now = deps.now ?? (() => new Date())

  if (input.confirm !== true) {
    return {
      ok: false,
      outcome: "confirmation_required",
      workspaceId: input.workspaceId,
      code: "confirmation_required",
      message:
        "Deleting a retained tenant database requires explicit operator confirmation.",
    }
  }

  if (input.reason.trim().length === 0) {
    return {
      ok: false,
      outcome: "reason_required",
      workspaceId: input.workspaceId,
      code: "reason_required",
      message: "A reason is required to delete a retained tenant database.",
    }
  }

  const registry = await deps.repository.getRegistry(input.workspaceId)

  if (!registry || registry.status !== "retained") {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "not_retained",
      message: "Only a retained tenant database can be deleted.",
    }
  }

  if (registry.storageMode !== "SHARED") {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "routing_not_shared",
      message:
        "Run the downgrade reverse copy first: deleting while routing still points at the dedicated database would lose data.",
    }
  }

  if (
    !registry.retainedUntil ||
    new Date(registry.retainedUntil).getTime() > now().getTime()
  ) {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "retention_not_elapsed",
      message: "The retention grace period has not elapsed yet.",
    }
  }

  if (registry.neonProjectId) {
    try {
      await deps.neon.deleteProject(registry.neonProjectId)
    } catch (error) {
      if (!(error instanceof NeonApiError && error.code === "neon_not_found")) {
        return {
          ok: false,
          outcome: "failed",
          workspaceId: input.workspaceId,
          code: errorCodeFor(error, "neon_delete_failed"),
          message: sanitizeError(error),
          step: "delete_project",
        }
      }
    }
  }

  await deps.repository.clearRetainedProject(input.workspaceId)

  return {
    ok: true,
    outcome: "deleted",
    workspaceId: input.workspaceId,
    projectId: null,
    steps: ["delete_project", "clear_registry"],
  }
}

export async function purgeSharedBusinessCopy(
  input: {
    workspaceId: string
    confirmVerified: boolean
    confirmPurge: boolean
  },
  deps: ProvisioningDeps
): Promise<ProvisioningResult> {
  const now = deps.now ?? (() => new Date())
  const graceDays = deps.purgeGraceDays ?? purgeGraceDaysFromEnv()
  const registry = await deps.repository.getRegistry(input.workspaceId)

  if (
    !registry ||
    registry.storageMode !== "DEDICATED" ||
    registry.status !== "active"
  ) {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "not_active_dedicated",
      message:
        "The shared copy can only be purged after the tenant is active on dedicated storage.",
    }
  }

  if (input.confirmVerified !== true || input.confirmPurge !== true) {
    return {
      ok: false,
      outcome: "confirmation_required",
      workspaceId: input.workspaceId,
      code: "confirmation_required",
      message:
        "Purging the shared business copy requires explicit verification and purge confirmation.",
    }
  }

  if (
    registry.provisionedAt &&
    new Date(registry.provisionedAt).getTime() + graceDays * 86_400_000 >
      now().getTime()
  ) {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "grace_not_elapsed",
      message:
        "The post-provisioning grace period has not elapsed yet; the shared copy is kept by default.",
    }
  }

  const completedJob = await deps.repository.latestCompletedUpgradeJob(
    input.workspaceId
  )

  if (completedJob?.steps.verify?.status !== "completed") {
    return {
      ok: false,
      outcome: "not_eligible",
      workspaceId: input.workspaceId,
      code: "verification_missing",
      message:
        "No completed verification record exists for this tenant; refusing to purge the shared copy.",
    }
  }

  const deleted = await deps.repository.deleteSharedBusinessRows(
    input.workspaceId
  )

  return {
    ok: true,
    outcome: "purged",
    workspaceId: input.workspaceId,
    steps: ["purge_shared_copy"],
    message: `Purged ${Object.keys(deleted).length} business tables from the shared copy.`,
  }
}

export async function exportTenantBusinessData(
  input: { workspaceId: string },
  deps: ProvisioningDeps
): Promise<{
  ok: boolean
  workspaceId: string
  exportedAt?: string
  tables?: Record<string, Array<Record<string, unknown>>>
  code?: string
  message?: string
}> {
  const registry = await deps.repository.getRegistry(input.workspaceId)

  if (
    !registry ||
    !registry.connectionStringEncrypted ||
    (registry.storageMode !== "DEDICATED" && registry.status !== "retained")
  ) {
    return {
      ok: false,
      workspaceId: input.workspaceId,
      code: "not_dedicated",
      message: "No dedicated tenant database is available to export.",
    }
  }

  let tenantConnection: TenantConnection | null = null
  try {
    const connectionString = decryptTenantConnectionString(
      registry.connectionStringEncrypted,
      input.workspaceId
    )
    tenantConnection = await deps.openTenantConnection(connectionString, {
      readOnly: true,
    })
    const tables = await exportBusinessRows(
      tenantConnection.client,
      input.workspaceId
    )
    return {
      ok: true,
      workspaceId: input.workspaceId,
      exportedAt: (deps.now?.() ?? new Date()).toISOString(),
      tables,
    }
  } catch (error) {
    return {
      ok: false,
      workspaceId: input.workspaceId,
      code: errorCodeFor(error, "export_failed"),
      message: sanitizeError(error),
    }
  } finally {
    if (tenantConnection) {
      await tenantConnection.close().catch(() => {})
    }
  }
}

/** Wires the production dependencies from environment/secrets. */
export function createDefaultProvisioningDeps(): ProvisioningDeps {
  return {
    repository: createSqlProvisioningRepository({
      withServiceTransaction: (fn) =>
        withControlPlaneTransaction({ actor: "service" }, fn),
    }),
    neon: neonClientFromEnv(),
    withSharedServiceTransaction: (fn) =>
      withControlPlaneTransaction({ actor: "service" }, fn),
    openTenantConnection: createPgTenantConnectionOpener(),
  }
}
