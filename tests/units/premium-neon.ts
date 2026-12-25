/**
 * Phase D: premium tenant isolated Neon provisioning + routing.
 *
 * MOCKED Neon API + in-memory fake DB - no Neon, no Postgres, no network. Covers:
 * - AES-256-GCM connection-string envelope roundtrip + tamper/wrong-workspace
 * - Neon API adapter request shape, 429/5xx retry, non-retryable 4xx, redaction,
 *   env config + project limit
 * - provisioning happy-path step order, idempotent re-run, failure resume,
 *   cap guard, verification failure, downgrade retention + explicit delete
 * - routing decisions (shared/dedicated/read-only/denied/forged) and bounded
 *   pool cache + idle eviction
 * - admin tenant reads never select connection_string_encrypted
 * - tenant schema is business-only (no auth/control tables)
 *
 * Real SQL copy/routing against two PGlite instances lives in
 * `pnpm check:premium:apply`. This suite does not touch live Neon.
 *
 *   pnpm test:units
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { createChecker } from "../helpers/env.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import {
  decryptTenantConnectionString,
  encryptTenantConnectionString,
  tenantDbEncryptionKeyConfigured,
} from "../../lib/tenancy/connection-crypto.ts"
import {
  BUSINESS_TABLE_NAMES,
} from "../../lib/tenancy/business-tables.ts"
import {
  NeonApiError,
  NeonConfigurationError,
  createNeonClient,
  neonConfigFromEnv,
  neonProjectLimitFromEnv,
  neonRegionFromEnv,
  type FetchLike,
  type NeonProject,
  type NeonProvisioningApi,
} from "../../lib/tenancy/neon-api.ts"
import {
  downgradePremiumTenant,
  provisionPremiumTenant,
  purgeSharedBusinessCopy,
  retainPremiumTenant,
  deleteRetainedTenantDatabase,
  UPGRADE_STEPS,
  createDefaultTenantDataMover,
  type ProvisioningDeps,
  type TenantDataMover,
} from "../../lib/tenancy/provisioning.ts"
import type {
  PremiumPlanRecord,
  ProvisioningJobRecord,
  ProvisioningRepository,
  TenantRegistryRecord,
} from "../../lib/tenancy/provisioning-repository.ts"
import {
  createTenantRouter,
  routeTenant,
  type TenantRegistryRouteRow,
} from "../../lib/tenancy/routing.ts"
import { loadTenantMigrationFiles } from "../../lib/tenancy/tenant-migrations.ts"
import {
  getTenantDetailFromDb,
  listTenantsFromDb,
} from "../../lib/admin/repository.ts"
import { resolveTenantModeFromDb } from "../../lib/tenancy/repository.ts"

const { check, finish } = createChecker()

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const TEST_KEY = Buffer.alloc(32, 7).toString("base64")
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const TENANT_URI = "postgresql://tenant:secretpw@tenant-1.neon.tech/neondb"

let clock = new Date("2026-12-24T10:00:00.000Z")
function now(): Date {
  return new Date(clock.getTime())
}

function resetClock(): void {
  clock = new Date("2026-12-24T10:00:00.000Z")
}

type Call = { url: string; method: string; body: unknown; headers: Record<string, string> }

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function makeFetch(
  handler: (call: Call) => Response | Promise<Response>
): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? "GET"
    const headers = (init?.headers ?? {}) as Record<string, string>
    const body = init?.body ? JSON.parse(String(init.body)) : null
    const call = { url, method, body, headers }
    calls.push(call)
    return handler(call)
  }
  return { fetchImpl, calls }
}

// ---------------------------------------------------------------------------
// In-memory provisioning repository (fake DB)
// ---------------------------------------------------------------------------

class MemoryRepository implements ProvisioningRepository {
  plans = new Map<string, PremiumPlanRecord>()
  registry = new Map<string, TenantRegistryRecord>()
  jobs: ProvisioningJobRecord[] = []
  events: string[] = []
  private seq = 0
  private nowFn: () => Date

  constructor(nowFn: () => Date = now) {
    this.nowFn = nowFn
  }

  seedRegistry(row: TenantRegistryRecord): void {
    this.registry.set(row.workspaceId, { ...row })
  }

  async getWorkspacePlan(workspaceId: string) {
    return this.plans.get(workspaceId) ?? null
  }
  async getRegistry(workspaceId: string) {
    const row = this.registry.get(workspaceId)
    return row ? { ...row } : null
  }
  async getJobByIdempotencyKey(workspaceId: string, idempotencyKey: string) {
    const job = this.jobs.find(
      (entry) =>
        entry.workspaceId === workspaceId && entry.idempotencyKey === idempotencyKey
    )
    return job ? { ...job, steps: { ...job.steps } } : null
  }
  async latestCompletedUpgradeJob(workspaceId: string) {
    const jobs = this.jobs
      .filter(
        (job) =>
          job.workspaceId === workspaceId &&
          job.kind === "upgrade" &&
          job.status === "completed"
      )
      .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
    const job = jobs[0]
    return job ? { ...job, steps: { ...job.steps } } : null
  }
  async markJobRunning(jobId: string) {
    const job = this.jobs.find((entry) => entry.id === jobId)
    if (!job) return
    if (job.status === "pending" || job.status === "failed") {
      job.status = "running"
      job.attempts += 1
      job.errorCode = null
      job.errorDetail = null
    }
    this.events.push(`markJobRunning:${jobId}`)
  }
  async reserveUpgrade(input: { workspaceId: string; idempotencyKey: string; region: string }) {
    this.events.push("reserveUpgrade")
    let row = this.registry.get(input.workspaceId)
    if (!row) {
      row = {
        workspaceId: input.workspaceId,
        storageMode: "SHARED",
        status: "provisioning",
        neonProjectId: null,
        neonBranchId: null,
        region: input.region,
        connectionStringEncrypted: null,
        schemaVersion: 1,
        provisionedAt: null,
        retainedUntil: null,
        lastError: null,
      }
      this.registry.set(input.workspaceId, row)
    } else if (!(row.storageMode === "DEDICATED" && row.status === "active")) {
      row.status = "provisioning"
      row.lastError = null
    }
    let job = this.jobs.find(
      (entry) =>
        entry.workspaceId === input.workspaceId &&
        entry.idempotencyKey === input.idempotencyKey
    )
    if (!job) {
      job = {
        id: `job-${++this.seq}`,
        workspaceId: input.workspaceId,
        kind: "upgrade",
        idempotencyKey: input.idempotencyKey,
        status: "pending",
        currentStep: null,
        steps: {},
        attempts: 0,
        errorCode: null,
        errorDetail: null,
        createdAt: this.nowFn().toISOString(),
        completedAt: null,
      }
      this.jobs.push(job)
    }
    return {
      registry: { ...row },
      job: { ...job, steps: { ...job.steps } },
    }
  }
  async saveProject(input: {
    workspaceId: string
    neonProjectId: string
    neonBranchId: string
    region: string
    connectionStringEncrypted: string
    databaseName: string
    roleName: string
  }) {
    this.events.push(`saveProject:${input.neonProjectId}`)
    const row = this.registry.get(input.workspaceId)
    if (!row) throw new Error("missing registry row")
    row.neonProjectId = input.neonProjectId
    row.neonBranchId = input.neonBranchId
    row.region = input.region
    row.connectionStringEncrypted = input.connectionStringEncrypted
  }
  async recordSchemaVersion(workspaceId: string, schemaVersion: number) {
    const row = this.registry.get(workspaceId)
    if (row) row.schemaVersion = schemaVersion
  }
  async recordStep(
    jobId: string,
    step: string,
    status: "completed" | "failed",
    detail?: Record<string, unknown>
  ) {
    this.events.push(`recordStep:${step}:${status}`)
    const job = this.jobs.find((entry) => entry.id === jobId)
    if (!job) return
    job.currentStep = step
    job.steps[step] = {
      status,
      at: this.nowFn().toISOString(),
      ...(detail ? { detail } : {}),
    }
  }
  async completeUpgrade(input: { jobId: string; workspaceId: string }) {
    this.events.push("completeUpgrade")
    const job = this.jobs.find((entry) => entry.id === input.jobId)
    if (job) {
      job.status = "completed"
      job.currentStep = "activate"
      job.completedAt = this.nowFn().toISOString()
    }
    const row = this.registry.get(input.workspaceId)
    if (row) {
      row.storageMode = "DEDICATED"
      row.status = "active"
      row.provisionedAt = this.nowFn().toISOString()
      row.lastError = null
    }
  }
  async failUpgrade(input: {
    jobId: string
    workspaceId: string
    step: string
    code: string
    detail: string
  }) {
    this.events.push(`failUpgrade:${input.step}`)
    const job = this.jobs.find((entry) => entry.id === input.jobId)
    if (job) {
      job.status = "failed"
      job.currentStep = input.step
      job.errorCode = input.code
      job.errorDetail = input.detail
    }
    const row = this.registry.get(input.workspaceId)
    if (row && row.storageMode === "SHARED") {
      row.status = "failed"
      row.lastError = input.detail
    }
  }
  async reserveDowngrade(input: { workspaceId: string; idempotencyKey: string }) {
    this.events.push("reserveDowngrade")
    const row = this.registry.get(input.workspaceId)
    if (!row) throw new Error("missing registry row")
    if (row.storageMode === "DEDICATED") row.status = "migrating"
    let job = this.jobs.find(
      (entry) =>
        entry.workspaceId === input.workspaceId &&
        entry.idempotencyKey === input.idempotencyKey
    )
    if (!job) {
      job = {
        id: `job-${++this.seq}`,
        workspaceId: input.workspaceId,
        kind: "downgrade",
        idempotencyKey: input.idempotencyKey,
        status: "pending",
        currentStep: null,
        steps: {},
        attempts: 0,
        errorCode: null,
        errorDetail: null,
        createdAt: this.nowFn().toISOString(),
        completedAt: null,
      }
      this.jobs.push(job)
    }
    return {
      registry: { ...row },
      job: { ...job, steps: { ...job.steps } },
    }
  }
  async completeDowngrade(input: {
    jobId: string
    workspaceId: string
    retainedUntil: string
  }) {
    this.events.push("completeDowngrade")
    const job = this.jobs.find((entry) => entry.id === input.jobId)
    if (job) {
      job.status = "completed"
      job.currentStep = "activate_shared"
      job.completedAt = this.nowFn().toISOString()
    }
    const row = this.registry.get(input.workspaceId)
    if (row) {
      row.storageMode = "SHARED"
      row.status = "retained"
      row.retainedUntil = input.retainedUntil
      row.lastError = null
    }
  }
  async failDowngrade(input: {
    jobId: string
    workspaceId: string
    step: string
    code: string
    detail: string
  }) {
    this.events.push(`failDowngrade:${input.step}`)
    const job = this.jobs.find((entry) => entry.id === input.jobId)
    if (job) {
      job.status = "failed"
      job.currentStep = input.step
      job.errorCode = input.code
      job.errorDetail = input.detail
    }
    const row = this.registry.get(input.workspaceId)
    if (row && row.storageMode === "DEDICATED") {
      row.status = "failed"
      row.lastError = input.detail
    }
  }
  async markRetained(input: { workspaceId: string; retainedUntil: string }) {
    const row = this.registry.get(input.workspaceId)
    if (row) {
      row.status = "retained"
      row.retainedUntil = input.retainedUntil
    }
  }
  async clearRetainedProject(workspaceId: string) {
    const row = this.registry.get(workspaceId)
    if (!row) return
    row.storageMode = "SHARED"
    row.status = "active"
    row.neonProjectId = null
    row.neonBranchId = null
    row.connectionStringEncrypted = null
    row.provisionedAt = null
    row.retainedUntil = null
  }
  async deleteSharedBusinessRows() {
    this.events.push("deleteSharedBusinessRows")
    return { stores: 1, products: 1 }
  }
  async listJobs(workspaceId: string) {
    return this.jobs.filter((job) => job.workspaceId === workspaceId)
  }
}

function fakeSharedClient(): QueryClient {
  return {
    async query() {
      return { rows: [] }
    },
  }
}

function fakeTenantClient(): QueryClient {
  const calls: unknown[] = []
  void calls
  return {
    async query() {
      return { rows: [] }
    },
  }
}

class FakeMover implements TenantDataMover {
  calls: string[] = []
  failOn: string | null = null
  failMessage = "mover failure"
  verifyOk = true

  async maybeFail(name: string) {
    this.calls.push(name)
    if (this.failOn === name) {
      this.failOn = null
      throw new Error(this.failMessage)
    }
  }

  async migrate() {
    await this.maybeFail("migrate")
    return { schemaVersion: 1 }
  }
  async copyToTenant() {
    await this.maybeFail("copyToTenant")
  }
  async verifyOnTenant() {
    await this.maybeFail("verifyOnTenant")
    return { ok: this.verifyOk, tables: [{ table: "stores", ok: this.verifyOk }] }
  }
  async copyToShared() {
    await this.maybeFail("copyToShared")
  }
  async verifyOnShared() {
    await this.maybeFail("verifyOnShared")
    return { ok: this.verifyOk, tables: [{ table: "stores", ok: this.verifyOk }] }
  }
}

type FakeNeon = NeonProvisioningApi & {
  calls: string[]
  projects: NeonProject[]
  deleted: string[]
  connectionString: string
}

function fakeNeon(options: { projectCount?: number; connectionString?: string } = {}): FakeNeon {
  const calls: string[] = []
  const deleted: string[] = []
  const connectionString = options.connectionString ?? TENANT_URI
  const projects: NeonProject[] = Array.from(
    { length: options.projectCount ?? 0 },
    (_, index) => ({
      id: `existing-${index}`,
      name: `existing-${index}`,
      region_id: "aws-ap-southeast-1",
    })
  )

  const result = (id: string) => ({
    project: { id, name: `bikry-tenant-${W1}`, region_id: "aws-ap-southeast-1" },
    connectionUri: connectionString,
    branchId: "br-1",
    databaseName: "neondb",
    roleName: "neondb_owner",
  })

  return {
    calls,
    projects,
    deleted,
    connectionString,
    async listProjects() {
      calls.push("listProjects")
      return [...projects]
    },
    async createProject() {
      calls.push("createProject")
      const id = `proj-${calls.length}`
      projects.push({ id, name: `bikry-tenant-${W1}`, region_id: "aws-ap-southeast-1" })
      return result(id)
    },
    async resolveProjectConnection(projectId: string) {
      calls.push(`resolveProjectConnection:${projectId}`)
      return result(projectId)
    },
    async getProject(projectId: string) {
      calls.push(`getProject:${projectId}`)
      return result(projectId).project
    },
    async deleteProject(projectId: string) {
      calls.push(`deleteProject:${projectId}`)
      deleted.push(projectId)
      return true
    },
    async suspendProject(projectId: string) {
      calls.push(`suspendProject:${projectId}`)
      return 1
    },
  }
}

function baseDeps(
  repository: MemoryRepository,
  neon: FakeNeon,
  mover: FakeMover
): ProvisioningDeps {
  return {
    repository,
    neon,
    withSharedServiceTransaction: (fn) => fn(fakeSharedClient()),
    openTenantConnection: async () => ({
      client: fakeTenantClient(),
      close: async () => {},
    }),
    dataMover: mover,
    now,
    projectLimit: 100,
    retentionDays: 30,
    purgeGraceDays: 7,
  }
}

function premiumPlan(
  overrides: Partial<PremiumPlanRecord> = {}
): PremiumPlanRecord {
  return {
    planKey: "PREMIUM",
    status: "ACTIVE",
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
    ...overrides,
  }
}

async function main(): Promise<void> {
  const originalKey = process.env.TENANT_DB_ENCRYPTION_KEY
  const originalApiKey = process.env.NEON_API_KEY
  const originalOrg = process.env.NEON_ORG_ID
  const originalRegion = process.env.NEON_REGION
  const originalLimit = process.env.NEON_PROJECT_LIMIT

  try {
    // -----------------------------------------------------------------------
    // Encryption
    // -----------------------------------------------------------------------
    delete process.env.TENANT_DB_ENCRYPTION_KEY
    check(
      "tenant encryption key is reported unconfigured when env is missing",
      tenantDbEncryptionKeyConfigured() === false
    )
    let missingKeyError = ""
    try {
      encryptTenantConnectionString(TENANT_URI, W1)
    } catch (error) {
      missingKeyError = error instanceof Error ? error.message : String(error)
    }
    check(
      "encrypting without TENANT_DB_ENCRYPTION_KEY fails clearly",
      missingKeyError.includes("TENANT_DB_ENCRYPTION_KEY"),
      missingKeyError
    )

    process.env.TENANT_DB_ENCRYPTION_KEY = TEST_KEY
    const encrypted = encryptTenantConnectionString(TENANT_URI, W1)
    const decrypted = decryptTenantConnectionString(encrypted, W1)
    check(
      "AES-256-GCM envelope roundtrips and is versioned",
      tenantDbEncryptionKeyConfigured() &&
        decrypted === TENANT_URI &&
        encrypted.startsWith("v1:") &&
        !encrypted.includes("secretpw") &&
        encrypted.split(":").length === 4,
      encrypted
    )

    let wrongWorkspaceFailed = false
    try {
      decryptTenantConnectionString(encrypted, W2)
    } catch {
      wrongWorkspaceFailed = true
    }

    const parts = encrypted.split(":")
    const cipherPart = parts[3]
    const tamperedCipher = `${parts[0]}:${parts[1]}:${parts[2]}:${
      cipherPart.startsWith("A") ? "B" : "A"
    }${cipherPart.slice(1)}`
    let tamperFailed = false
    try {
      decryptTenantConnectionString(tamperedCipher, W1)
    } catch {
      tamperFailed = true
    }
    const tamperedTag = `${parts[0]}:${parts[1]}:${
      parts[2].startsWith("A") ? "B" : "A"
    }${parts[2].slice(1)}:${parts[3]}`
    let tagTamperFailed = false
    try {
      decryptTenantConnectionString(tamperedTag, W1)
    } catch {
      tagTamperFailed = true
    }

    check(
      "ciphertext is bound to workspace id and tampering fails authenticated decryption",
      wrongWorkspaceFailed && tamperFailed && tagTamperFailed,
      { wrongWorkspaceFailed, tamperFailed, tagTamperFailed }
    )

    // -----------------------------------------------------------------------
    // Neon API client (mocked fetch)
    // -----------------------------------------------------------------------
    const secretKey = "napi_very_secret_test_key"
    const { fetchImpl, calls } = makeFetch((call) => {
      if (call.url.includes("/projects?") || call.url.endsWith("/projects")) {
        return jsonResponse({
          project: { id: "proj-live", name: "bikry-tenant-x", region_id: "aws-ap-southeast-1" },
          connection_uris: [
            {
              connection_uri: TENANT_URI,
              branch_id: "br-live",
              database_name: "neondb",
              role_name: "neondb_owner",
            },
          ],
        }) as unknown as Response
      }
      return jsonResponse({ projects: [] })
    })
    // createNeonClient POST /projects: return the create shape directly
    const createFetch = makeFetch(() =>
      jsonResponse({
        project: { id: "proj-live", name: "bikry-tenant-x", region_id: "aws-ap-southeast-1" },
        connection_uris: [
          {
            connection_uri: TENANT_URI,
            branch_id: "br-live",
            database_name: "neondb",
            role_name: "neondb_owner",
          },
        ],
      })
    )
    const neonForShape = createNeonClient({
      apiKey: secretKey,
      orgId: "org-1",
      region: "aws-ap-southeast-1",
      fetchImpl: createFetch.fetchImpl,
    })
    const created = await neonForShape.createProject({ name: "bikry-tenant-x" })
    const createCall = createFetch.calls[0]
    check(
      "createProject posts region/org/name with Bearer auth and parses connection URI",
      created.project.id === "proj-live" &&
        created.branchId === "br-live" &&
        created.connectionUri === TENANT_URI &&
        createCall?.method === "POST" &&
        createCall.url.endsWith("/projects") &&
        createCall.headers.Authorization === `Bearer ${secretKey}` &&
        (createCall.body as { project: { region_id: string; org_id: string } }).project
          .region_id === "aws-ap-southeast-1" &&
        (createCall.body as { project: { org_id: string } }).project.org_id === "org-1",
      { createCall, created }
    )
    void fetchImpl
    void calls

    const endpointFetch = makeFetch((call) => {
      const path = call.url.replace(/^https?:\/\/[^/]+\/api\/v2/, "")
      if (path.startsWith("/projects?") && call.method === "GET") {
        return jsonResponse({
          projects: [{ id: "p1", name: "n1", region_id: "r" }],
        })
      }
      if (path === "/projects/p1" && call.method === "GET") {
        return jsonResponse({
          project: { id: "p1", name: "n1", region_id: "r" },
        })
      }
      if (path === "/projects/p1/branches" && call.method === "POST") {
        return jsonResponse({ branch: { id: "b1", name: "br" } })
      }
      if (path === "/projects/p1/branches/b1/databases") {
        return jsonResponse({
          database: { name: "db1", owner_name: "role1" },
        })
      }
      if (path === "/projects/p1/branches/b1/roles") {
        return jsonResponse({
          role: { name: "role1", password: "pw" },
        })
      }
      if (path.startsWith("/projects/p1/connection_uri")) {
        return jsonResponse({ uri: TENANT_URI })
      }
      if (path === "/projects/p1/endpoints" && call.method === "GET") {
        return jsonResponse({ endpoints: [{ id: "ep1" }] })
      }
      if (path === "/projects/p1/endpoints/ep1/suspend") {
        return jsonResponse({})
      }
      if (path === "/projects/p1" && call.method === "DELETE") {
        return jsonResponse({})
      }
      return jsonResponse({ message: "unexpected" }, 400)
    })
    const endpointClient = createNeonClient({
      apiKey: secretKey,
      region: "aws-ap-southeast-1",
      fetchImpl: endpointFetch.fetchImpl,
    })
    const projects = await endpointClient.listProjects()
    const project = await endpointClient.getProject("p1")
    const branch = await endpointClient.createBranch("p1", { name: "br" })
    const database = await endpointClient.createDatabase("p1", "b1", {
      name: "db1",
      ownerName: "role1",
    })
    const role = await endpointClient.createRole("p1", "b1", { name: "role1" })
    const uri = await endpointClient.getConnectionUri("p1", {
      branchId: "b1",
      databaseName: "db1",
      roleName: "role1",
    })
    const suspended = await endpointClient.suspendProject("p1")
    const projectDeleted = await endpointClient.deleteProject("p1")
    check(
      "Neon adapter covers list/get/branch/database/role/connection URI/suspend/delete endpoints",
      projects.length === 1 &&
        project.id === "p1" &&
        branch.id === "b1" &&
        database.name === "db1" &&
        role.name === "role1" &&
        uri === TENANT_URI &&
        suspended === 1 &&
        projectDeleted === true &&
        endpointFetch.calls.some(
          (call) =>
            call.method === "DELETE" &&
            call.url.endsWith("/projects/p1")
        ) &&
        endpointFetch.calls.some((call) =>
          call.url.includes("/branches/b1/roles")
        ),
      { count: endpointFetch.calls.length, projects, branch, database, role, uri, suspended, projectDeleted }
    )

    let attempts = 0
    const delays: number[] = []
    const retryFetch = makeFetch(() => {
      attempts += 1
      if (attempts === 1) return jsonResponse({ message: "slow down" }, 429)
      if (attempts === 2) return jsonResponse({ message: "boom" }, 503)
      return jsonResponse({ project: { id: "p-retry", name: "n", region_id: "r" } })
    })
    const retryClient = createNeonClient({
      apiKey: secretKey,
      region: "aws-ap-southeast-1",
      fetchImpl: retryFetch.fetchImpl,
      maxRetries: 3,
      retryBaseDelayMs: 10,
      sleep: async (ms) => {
        delays.push(ms)
      },
    })
    const retryProject = await retryClient.getProject("p-retry")
    check(
      "retries 429 and 5xx with exponential backoff then succeeds",
      retryProject.id === "p-retry" &&
        attempts === 3 &&
        delays.length === 2 &&
        delays[0] === 10 &&
        delays[1] === 20,
      { attempts, delays }
    )

    let nonRetryAttempts = 0
    const badFetch = makeFetch(() => {
      nonRetryAttempts += 1
      return jsonResponse(
        {
          message: `bad key ${secretKey} uri ${TENANT_URI}`,
        },
        400
      )
    })
    const badClient = createNeonClient({
      apiKey: secretKey,
      region: "aws-ap-southeast-1",
      fetchImpl: badFetch.fetchImpl,
      retryBaseDelayMs: 0,
      sleep: async () => {},
    })
    let apiError: neonErrorShape | null = null
    try {
      await badClient.createProject({ name: "x" })
    } catch (error) {
      apiError = error as neonErrorShape
    }
    check(
      "4xx fails fast without retry and error text never leaks key or URI",
      nonRetryAttempts === 1 &&
        apiError instanceof NeonApiError &&
        apiError.status === 400 &&
        apiError.code === "neon_validation_failed" &&
        !apiError.message.includes(secretKey) &&
        !apiError.message.includes("secretpw") &&
        !apiError.message.includes("tenant-1.neon.tech"),
      { nonRetryAttempts, apiError: apiError?.message }
    )

    const timeoutClient = createNeonClient({
      apiKey: secretKey,
      region: "aws-ap-southeast-1",
      fetchImpl: async () => {
        const error = new Error("timed out")
        error.name = "TimeoutError"
        throw error
      },
    })
    let timeoutCode = ""
    try {
      await timeoutClient.getProject("p")
    } catch (error) {
      timeoutCode = error instanceof NeonApiError ? error.code : "other"
    }
    check("timeouts map to neon_timeout", timeoutCode === "neon_timeout", timeoutCode)

    delete process.env.NEON_API_KEY
    let configError = ""
    try {
      neonConfigFromEnv()
    } catch (error) {
      configError =
        error instanceof NeonConfigurationError ? error.message : String(error)
    }
    delete process.env.NEON_ORG_ID
    delete process.env.NEON_REGION
    delete process.env.NEON_PROJECT_LIMIT
    check(
      "env config requires NEON_API_KEY and defaults region to Singapore (aws-ap-southeast-1)",
      configError.includes("NEON_API_KEY") &&
        neonRegionFromEnv() === "aws-ap-southeast-1" &&
        neonProjectLimitFromEnv() === 100 &&
        (() => {
          process.env.NEON_PROJECT_LIMIT = "1000"
          const scale = neonProjectLimitFromEnv()
          delete process.env.NEON_PROJECT_LIMIT
          return scale === 1000
        })(),
      { configError }
    )

    // -----------------------------------------------------------------------
    // Routing decisions + pool cache
    // -----------------------------------------------------------------------
    resetClock()
    const baseRow: TenantRegistryRouteRow = {
      workspace_id: W1,
      storage_mode: "DEDICATED",
      status: "active",
      connection_string_encrypted: encrypted,
      neon_project_id: "proj-1",
      retained_until: null,
    }
    const routeResults = {
      missing: routeTenant(W1, null, now()),
      sharedFailed: routeTenant(
        W1,
        { ...baseRow, storage_mode: "SHARED", status: "failed" },
        now()
      ),
      dedicatedActive: routeTenant(W1, baseRow, now()),
      dedicatedFailed: routeTenant(
        W1,
        { ...baseRow, status: "failed" },
        now()
      ),
      dedicatedMigrating: routeTenant(
        W1,
        { ...baseRow, status: "migrating" },
        now()
      ),
      retainedReadOnly: routeTenant(
        W1,
        {
          ...baseRow,
          status: "retained",
          retained_until: "2026-12-25T00:00:00.000Z",
        },
        now()
      ),
      retainedExpired: routeTenant(
        W1,
        {
          ...baseRow,
          status: "retained",
          retained_until: "2026-12-23T00:00:00.000Z",
        },
        now()
      ),
      provisioning: routeTenant(
        W1,
        { ...baseRow, status: "provisioning" },
        now()
      ),
      missingConnection: routeTenant(
        W1,
        { ...baseRow, connection_string_encrypted: null },
        now()
      ),
      forged: routeTenant(W2, baseRow, now()),
    }
    check(
      "routeTenant routes shared/dedicated/retained-read-only and denies forged or incomplete rows",
      routeResults.missing.kind === "shared" &&
        routeResults.sharedFailed.kind === "shared" &&
        routeResults.dedicatedActive.kind === "dedicated" &&
        !routeResults.dedicatedActive.readOnly &&
        routeResults.dedicatedFailed.kind === "dedicated" &&
        routeResults.dedicatedMigrating.kind === "dedicated" &&
        routeResults.retainedReadOnly.kind === "dedicated" &&
        routeResults.retainedReadOnly.readOnly === true &&
        routeResults.retainedExpired.kind === "deny" &&
        routeResults.retainedExpired.code === "tenant_retained_expired" &&
        routeResults.provisioning.kind === "deny" &&
        routeResults.missingConnection.kind === "deny" &&
        routeResults.forged.kind === "deny" &&
        routeResults.forged.code === "tenant_registry_mismatch",
      routeResults
    )

    let fakeClock = new Date("2026-12-24T10:00:00.000Z")
    const sharedPool = { id: "shared", ended: 0, end: async () => { sharedPool.ended += 1 } }
    const createdPools: Array<{
      id: string
      readOnly: boolean
      connectionString: string
      ended: number
      end: () => Promise<void>
    }> = []
    const rows = new Map<string, TenantRegistryRouteRow>()
    rows.set(W1, { ...baseRow, connection_string_encrypted: encrypted })
    const encryptedW2 = encryptTenantConnectionString(
      "postgresql://tenant:two@tenant-2.neon.tech/neondb",
      W2
    )
    rows.set(W2, {
      ...baseRow,
      workspace_id: W2,
      neon_project_id: "proj-2",
      connection_string_encrypted: encryptedW2,
    })
    const router = createTenantRouter({
      getSharedPool: () => sharedPool as unknown as never,
      loadRegistry: async (workspaceId) => rows.get(workspaceId) ?? null,
      createDedicatedPool: (connectionString, options) => {
        const pool = {
          id: `tenant-${createdPools.length + 1}`,
          readOnly: options.readOnly,
          connectionString,
          ended: 0,
          end: async () => {
            pool.ended += 1
          },
        }
        createdPools.push(pool)
        return pool as unknown as never
      },
      maxPools: 1,
      idleMs: 60_000,
      now: () => fakeClock,
    })

    const p1a = (await router.resolve(W1)) as unknown as (typeof createdPools)[number]
    const p1b = (await router.resolve(W1)) as unknown as (typeof createdPools)[number]
    const sharedResolved = (await router.resolve() ) as unknown as typeof sharedPool
    const unknown = (await router.resolve("cccccccc-cccc-4ccc-8ccc-cccccccccccc")) as unknown as typeof sharedPool
    const p2 = (await router.resolve(W2)) as unknown as (typeof createdPools)[number]
    const w1Evicted = createdPools[0]?.ended === 1
    const p1Again = (await router.resolve(W1)) as unknown as (typeof createdPools)[number]

    check(
      "router caches per workspace, bounds pool cache, and never reuses another tenant's pool",
      p1a === p1b &&
        p1a.connectionString === TENANT_URI &&
        p1a.connectionString !== encrypted &&
        sharedResolved === sharedPool &&
        unknown === sharedPool &&
        p2 !== p1a &&
        p2.connectionString.includes("tenant-2") &&
        w1Evicted &&
        p1Again !== p1a &&
        router.cacheSize() === 1,
      {
        p1a: p1a?.id,
        p2: p2?.id,
        w1Evicted,
        p1Again: p1Again?.id,
        cache: router.cacheSize(),
      }
    )

    fakeClock = new Date(fakeClock.getTime() + 61_000)
    const p1AfterIdle = (await router.resolve(W1)) as unknown as (typeof createdPools)[number]
    check(
      "idle tenant pools are evicted and recreated on next use",
      p1AfterIdle !== p1Again && p1Again.ended === 1,
      { previous: p1Again.id, next: p1AfterIdle.id }
    )

    // Retained switches the cached pool to read-only.
    rows.set(W1, {
      ...baseRow,
      status: "retained",
      retained_until: "2026-12-25T00:00:00.000Z",
      connection_string_encrypted: encrypted,
    })
    const p1Retained = (await router.resolve(W1)) as unknown as (typeof createdPools)[number]
    check(
      "retained tenant gets a freshly-created read-only pool",
      p1Retained.readOnly === true &&
        p1Retained.id !== p1AfterIdle.id &&
        p1AfterIdle.ended === 1,
      { p1Retained, endedOld: p1AfterIdle.ended }
    )
    rows.set(W1, { ...baseRow, retained_until: "2026-12-23T00:00:00.000Z", status: "retained" })
    let expiredDenied = false
    try {
      await router.resolve(W1)
    } catch (error) {
      expiredDenied = (error as { code?: string }).code === "tenant_retained_expired"
    }
    check("expired retention denies routing instead of leaking the shared pool", expiredDenied)
    await router.closeAll()

    // -----------------------------------------------------------------------
    // Provisioning: happy path
    // -----------------------------------------------------------------------
    resetClock()
    const repo = new MemoryRepository()
    repo.plans.set(W1, premiumPlan())
    const neon = fakeNeon()
    const mover = new FakeMover()
    const deps = baseDeps(repo, neon, mover)

    const happy = await provisionPremiumTenant({ workspaceId: W1 }, deps)
    const stored = repo.registry.get(W1)!
    const storedPlain = stored.connectionStringEncrypted
      ? decryptTenantConnectionString(stored.connectionStringEncrypted, W1)
      : ""
    check(
      "provision happy path runs steps in order, encrypts the connection string, and flips routing",
      happy.ok &&
        happy.outcome === "provisioned" &&
        JSON.stringify(happy.steps) === JSON.stringify([...UPGRADE_STEPS]) &&
        JSON.stringify(mover.calls) ===
          JSON.stringify(["migrate", "copyToTenant", "verifyOnTenant"]) &&
        neon.calls.filter((call) => call === "createProject").length === 1 &&
        stored.storageMode === "DEDICATED" &&
        stored.status === "active" &&
        stored.neonProjectId?.startsWith("proj-") === true &&
        stored.connectionStringEncrypted?.startsWith("v1:") === true &&
        !stored.connectionStringEncrypted?.includes("secretpw") &&
        storedPlain === TENANT_URI &&
        repo.jobs[0]?.status === "completed",
      { happy, stored, moverCalls: mover.calls, neonCalls: neon.calls }
    )

    const repeats = await provisionPremiumTenant({ workspaceId: W1 }, deps)
    check(
      "re-running an already provisioned tenant is idempotent (no Neon call)",
      repeats.ok &&
        repeats.outcome === "already_provisioned" &&
        neon.calls.filter((call) => call === "createProject").length === 1,
      repeats
    )

    // -----------------------------------------------------------------------
    // Provisioning: cap guard
    // -----------------------------------------------------------------------
    resetClock()
    const capRepo = new MemoryRepository()
    capRepo.plans.set(W1, premiumPlan())
    const capNeon = fakeNeon({ projectCount: 100 })
    const capMover = new FakeMover()
    const capResult = await provisionPremiumTenant(
      { workspaceId: W1 },
      baseDeps(capRepo, capNeon, capMover)
    )
    check(
      "Neon project limit guard refuses with a clear operator error and no partial provision",
      !capResult.ok &&
        capResult.outcome === "cap_reached" &&
        capResult.message?.includes("100") === true &&
        capNeon.calls.includes("createProject") === false &&
        capRepo.jobs.length === 0 &&
        capRepo.registry.size === 0 &&
        capMover.calls.length === 0,
      { capResult, jobs: capRepo.jobs.length, registry: capRepo.registry.size }
    )

    // Free plan is not eligible.
    const freeRepo = new MemoryRepository()
    freeRepo.plans.set(W1, premiumPlan({ planKey: "FREE", status: "ACTIVE" }))
    const freeResult = await provisionPremiumTenant(
      { workspaceId: W1 },
      baseDeps(freeRepo, fakeNeon(), new FakeMover())
    )
    check(
      "non-premium plans are refused before any Neon or registry work",
      !freeResult.ok && freeResult.outcome === "not_eligible",
      freeResult
    )

    // -----------------------------------------------------------------------
    // Provisioning: failure resume + redaction
    // -----------------------------------------------------------------------
    resetClock()
    const resumeRepo = new MemoryRepository()
    resumeRepo.plans.set(W1, premiumPlan())
    const resumeNeon = fakeNeon()
    const resumeMover = new FakeMover()
    resumeMover.failOn = "copyToTenant"
    resumeMover.failMessage = `copy failed while writing ${TENANT_URI}`
    const resumeDeps = baseDeps(resumeRepo, resumeNeon, resumeMover)

    const firstFailure = await provisionPremiumTenant({ workspaceId: W1 }, resumeDeps)
    const failedRegistry = resumeRepo.registry.get(W1)!
    const failedJob = resumeRepo.jobs.find((job) => job.workspaceId === W1)!
    check(
      "failure at copy leaves routing shared, marks failed, keeps the Neon project for resume, and redacts secrets",
      !firstFailure.ok &&
        firstFailure.step === "copy_rows" &&
        failedRegistry.storageMode === "SHARED" &&
        failedRegistry.status === "failed" &&
        failedRegistry.neonProjectId !== null &&
        failedRegistry.connectionStringEncrypted !== null &&
        failedJob.status === "failed" &&
        failedJob.errorCode === "copy_rows_failed" &&
        !failedJob.errorDetail?.includes("secretpw") &&
        !failedJob.errorDetail?.includes("tenant-1.neon.tech") &&
        resumeNeon.calls.filter((call) => call === "createProject").length === 1,
      { firstFailure, failedRegistry, failedJob }
    )

    const resumed = await provisionPremiumTenant({ workspaceId: W1 }, resumeDeps)
    const resumedRegistry = resumeRepo.registry.get(W1)!
    check(
      "re-running the same idempotency key resumes from the failed step without duplicating the Neon project",
      resumed.ok &&
        resumed.outcome === "provisioned" &&
        resumedRegistry.storageMode === "DEDICATED" &&
        resumedRegistry.status === "active" &&
        resumeNeon.calls.filter((call) => call === "createProject").length === 1 &&
        JSON.stringify(resumed.steps) === JSON.stringify([...UPGRADE_STEPS]) &&
        resumeMover.calls.filter((call) => call === "copyToTenant").length === 2,
      { resumed, resumeNeonCalls: resumeNeon.calls }
    )

    // Verification failure also leaves routing unchanged.
    resetClock()
    const verifyRepo = new MemoryRepository()
    verifyRepo.plans.set(W1, premiumPlan())
    const verifyMover = new FakeMover()
    verifyMover.verifyOk = false
    const verifyResult = await provisionPremiumTenant(
      { workspaceId: W1 },
      baseDeps(verifyRepo, fakeNeon(), verifyMover)
    )
    check(
      "failed verification leaves the workspace on shared storage",
      !verifyResult.ok &&
        verifyResult.code === "verification_failed" &&
        verifyRepo.registry.get(W1)?.storageMode === "SHARED" &&
        verifyRepo.registry.get(W1)?.status === "failed",
      verifyResult
    )

    // -----------------------------------------------------------------------
    // Downgrade: reverse copy + retention, no silent delete
    // -----------------------------------------------------------------------
    resetClock()
    const downRepo = new MemoryRepository()
    downRepo.plans.set(W1, premiumPlan({ planKey: "STANDARD", status: "ACTIVE" }))
    const dedicatedEncrypted = encryptTenantConnectionString(TENANT_URI, W1)
    downRepo.seedRegistry({
      workspaceId: W1,
      storageMode: "DEDICATED",
      status: "active",
      neonProjectId: "proj-down",
      neonBranchId: "br-down",
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: dedicatedEncrypted,
      schemaVersion: 1,
      provisionedAt: "2026-12-20T00:00:00.000Z",
      retainedUntil: null,
      lastError: null,
    })
    // Seed the completed upgrade job so purge verification has a record.
    downRepo.jobs.push({
      id: "job-seed",
      workspaceId: W1,
      kind: "upgrade",
      idempotencyKey: "seed",
      status: "completed",
      currentStep: "activate",
      steps: {
        verify: { status: "completed", at: "2026-12-20T00:00:00.000Z" },
      },
      attempts: 1,
      errorCode: null,
      errorDetail: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      completedAt: "2026-12-20T00:00:00.000Z",
    })
    const downNeon = fakeNeon()
    const downMover = new FakeMover()
    const downDeps = baseDeps(downRepo, downNeon, downMover)

    const downgraded = await downgradePremiumTenant({ workspaceId: W1 }, downDeps)
    const retainedRow = downRepo.registry.get(W1)!
    check(
      "downgrade reverse-copies, verifies, flips routing to shared, and retains the premium DB without deleting",
      downgraded.ok &&
        downgraded.outcome === "downgraded" &&
        retainedRow.storageMode === "SHARED" &&
        retainedRow.status === "retained" &&
        retainedRow.neonProjectId === "proj-down" &&
        retainedRow.connectionStringEncrypted === dedicatedEncrypted &&
        retainedRow.retainedUntil !== null &&
        new Date(retainedRow.retainedUntil).getTime() > now().getTime() &&
        JSON.stringify(downMover.calls) ===
          JSON.stringify(["copyToShared", "verifyOnShared"]) &&
        downNeon.deleted.length === 0,
      { downgraded, retainedRow, moverCalls: downMover.calls }
    )

    const earlyDelete = await deleteRetainedTenantDatabase(
      { workspaceId: W1, confirm: true, reason: "cleanup" },
      downDeps
    )
    check(
      "retained project cannot be deleted before the retention grace elapses",
      !earlyDelete.ok &&
        earlyDelete.code === "retention_not_elapsed" &&
        downNeon.deleted.length === 0,
      earlyDelete
    )

    clock = new Date(now().getTime() + 31 * 86_400_000)
    const unconfirmed = await deleteRetainedTenantDatabase(
      { workspaceId: W1, confirm: false, reason: "cleanup" },
      downDeps
    )
    const deleted = await deleteRetainedTenantDatabase(
      { workspaceId: W1, confirm: true, reason: "retention elapsed" },
      downDeps
    )
    const cleared = downRepo.registry.get(W1)!
    check(
      "deletion requires explicit confirmation after retention, calls Neon delete, and clears credentials",
      !unconfirmed.ok &&
        unconfirmed.code === "confirmation_required" &&
        deleted.ok &&
        downNeon.deleted.length === 1 &&
        downNeon.deleted[0] === "proj-down" &&
        cleared.storageMode === "SHARED" &&
        cleared.status === "active" &&
        cleared.neonProjectId === null &&
        cleared.connectionStringEncrypted === null &&
        cleared.retainedUntil === null,
      { unconfirmed, deleted, cleared }
    )

    // Downgrade failure leaves routing dedicated.
    resetClock()
    const failDownRepo = new MemoryRepository()
    failDownRepo.plans.set(W1, premiumPlan({ planKey: "STANDARD", status: "ACTIVE" }))
    failDownRepo.seedRegistry({
      workspaceId: W1,
      storageMode: "DEDICATED",
      status: "active",
      neonProjectId: "proj-down-fail",
      neonBranchId: "br-down",
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: dedicatedEncrypted,
      schemaVersion: 1,
      provisionedAt: "2026-12-20T00:00:00.000Z",
      retainedUntil: null,
      lastError: null,
    })
    const failDownMover = new FakeMover()
    failDownMover.failOn = "copyToShared"
    const failDownNeon = fakeNeon()
    const failDown = await downgradePremiumTenant(
      { workspaceId: W1 },
      baseDeps(failDownRepo, failDownNeon, failDownMover)
    )
    check(
      "failed downgrade keeps dedicated routing and never deletes the premium DB",
      !failDown.ok &&
        failDown.step === "reverse_copy" &&
        failDownRepo.registry.get(W1)?.storageMode === "DEDICATED" &&
        failDownRepo.registry.get(W1)?.status === "failed" &&
        failDownNeon.deleted.length === 0,
      failDown
    )

    // Cancel/retain path never deletes.
    const cancelRepo = new MemoryRepository()
    cancelRepo.seedRegistry({
      workspaceId: W1,
      storageMode: "DEDICATED",
      status: "active",
      neonProjectId: "proj-cancel",
      neonBranchId: "br",
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: dedicatedEncrypted,
      schemaVersion: 1,
      provisionedAt: "2026-12-20T00:00:00.000Z",
      retainedUntil: null,
      lastError: null,
    })
    const cancelNeon = fakeNeon()
    const retainResult = await retainPremiumTenant(
      { workspaceId: W1, retentionDays: 10 },
      baseDeps(cancelRepo, cancelNeon, new FakeMover())
    )
    check(
      "cancel/retention marks the tenant retained read-only with no Neon deletion",
      retainResult.ok &&
        retainResult.outcome === "retained" &&
        cancelRepo.registry.get(W1)?.status === "retained" &&
        cancelRepo.registry.get(W1)?.retainedUntil !== null &&
        cancelNeon.deleted.length === 0,
      retainResult
    )

    // Shared-copy purge requires explicit flags + grace + verification.
    const purgeRepo = new MemoryRepository()
    purgeRepo.seedRegistry({
      workspaceId: W1,
      storageMode: "DEDICATED",
      status: "active",
      neonProjectId: "proj-purge",
      neonBranchId: "br",
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: dedicatedEncrypted,
      schemaVersion: 1,
      provisionedAt: "2026-12-01T00:00:00.000Z",
      retainedUntil: null,
      lastError: null,
    })
    purgeRepo.jobs.push({
      id: "job-verify",
      workspaceId: W1,
      kind: "upgrade",
      idempotencyKey: "seed",
      status: "completed",
      currentStep: "activate",
      steps: { verify: { status: "completed", at: "2026-12-20T00:00:00.000Z" } },
      attempts: 1,
      errorCode: null,
      errorDetail: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      completedAt: "2026-12-20T00:00:00.000Z",
    })
    const purgeDeps = baseDeps(purgeRepo, fakeNeon(), new FakeMover())
    const purgeRefused = await purgeSharedBusinessCopy(
      { workspaceId: W1, confirmVerified: false, confirmPurge: true },
      purgeDeps
    )
    const purgeOk = await purgeSharedBusinessCopy(
      { workspaceId: W1, confirmVerified: true, confirmPurge: true },
      purgeDeps
    )
    check(
      "shared-copy purge is operator-only and requires confirmation, grace, and verification",
      !purgeRefused.ok &&
        purgeRefused.code === "confirmation_required" &&
        purgeOk.ok &&
        purgeOk.outcome === "purged" &&
        purgeRepo.events.includes("deleteSharedBusinessRows"),
      { purgeRefused, purgeOk }
    )

    // -----------------------------------------------------------------------
    // Provisioning resume after a schema-migration failure
    // -----------------------------------------------------------------------
    resetClock()
    const migrateRepo = new MemoryRepository()
    migrateRepo.plans.set(W1, premiumPlan())
    const migrateNeon = fakeNeon()
    const migrateMover = new FakeMover()
    migrateMover.failOn = "migrate"
    const migrateDeps = baseDeps(migrateRepo, migrateNeon, migrateMover)

    const migrateFailure = await provisionPremiumTenant(
      { workspaceId: W1 },
      migrateDeps
    )
    const migrateResumed = await provisionPremiumTenant(
      { workspaceId: W1 },
      migrateDeps
    )
    check(
      "a migrate_schema failure resumes without creating a second Neon project",
      !migrateFailure.ok &&
        migrateFailure.step === "migrate_schema" &&
        migrateRepo.registry.get(W1)?.neonProjectId !== null &&
        migrateResumed.ok &&
        migrateResumed.outcome === "provisioned" &&
        migrateNeon.calls.filter((call) => call === "createProject").length ===
          1 &&
        migrateMover.calls.filter((call) => call === "migrate").length === 2 &&
        migrateMover.calls.filter((call) => call === "copyToTenant").length ===
          1 &&
        migrateRepo.registry.get(W1)?.storageMode === "DEDICATED",
      {
        migrateFailure,
        migrateResumed,
        moverCalls: migrateMover.calls,
        registry: migrateRepo.registry.get(W1),
      }
    )

    // A failed downgrade can be retried to completion without losing the project.
    const failDownRetry = await downgradePremiumTenant(
      { workspaceId: W1 },
      baseDeps(failDownRepo, failDownNeon, failDownMover)
    )
    check(
      "a failed downgrade resumes on retry, retains the project and deletes nothing",
      failDownRetry.ok &&
        failDownRetry.outcome === "downgraded" &&
        failDownRepo.registry.get(W1)?.storageMode === "SHARED" &&
        failDownRepo.registry.get(W1)?.status === "retained" &&
        failDownRetry.retainedUntil !== null &&
        failDownNeon.deleted.length === 0 &&
        failDownMover.calls.filter((call) => call === "copyToShared").length ===
          2 &&
        failDownMover.calls.filter((call) => call === "verifyOnShared").length ===
          1,
      {
        failDownRetry,
        moverCalls: failDownMover.calls,
        registry: failDownRepo.registry.get(W1),
      }
    )

    // -----------------------------------------------------------------------
    // Retention deletion safety
    // -----------------------------------------------------------------------
    const retainedRegistry: TenantRegistryRecord = {
      workspaceId: W1,
      storageMode: "DEDICATED",
      status: "retained",
      neonProjectId: "proj-retained-route",
      neonBranchId: "br-retained",
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: dedicatedEncrypted,
      schemaVersion: 1,
      provisionedAt: "2026-12-01T00:00:00.000Z",
      retainedUntil: "2026-12-01T00:00:00.000Z",
      lastError: null,
    }
    const routingRepo = new MemoryRepository()
    routingRepo.seedRegistry(retainedRegistry)
    const routingNeon = fakeNeon()
    const routingDelete = await deleteRetainedTenantDatabase(
      { workspaceId: W1, confirm: true, reason: "routing safety check" },
      baseDeps(routingRepo, routingNeon, new FakeMover())
    )
    check(
      "a retained tenant still routed to dedicated storage cannot be deleted",
      !routingDelete.ok &&
        routingDelete.code === "routing_not_shared" &&
        routingNeon.deleted.length === 0 &&
        routingRepo.registry.get(W1)?.neonProjectId === "proj-retained-route",
      routingDelete
    )

    const deleteFailRepo = new MemoryRepository()
    deleteFailRepo.seedRegistry({
      ...retainedRegistry,
      storageMode: "SHARED",
      status: "retained",
      neonProjectId: "proj-delete-fail",
    })
    const deleteFailNeon = fakeNeon()
    deleteFailNeon.deleteProject = async (projectId: string) => {
      deleteFailNeon.calls.push(`deleteProject:${projectId}`)
      throw new NeonApiError("Neon delete failed", {
        status: 500,
        code: "neon_server_error",
        retryable: true,
      })
    }
    const deleteFailed = await deleteRetainedTenantDatabase(
      { workspaceId: W1, confirm: true, reason: "delete failure safety check" },
      baseDeps(deleteFailRepo, deleteFailNeon, new FakeMover())
    )
    const retainedAfterDeleteFailure = deleteFailRepo.registry.get(W1)!
    check(
      "a Neon delete failure keeps the retained registry row and credentials for retry",
      !deleteFailed.ok &&
        deleteFailed.code === "neon_server_error" &&
        retainedAfterDeleteFailure.status === "retained" &&
        retainedAfterDeleteFailure.neonProjectId === "proj-delete-fail" &&
        retainedAfterDeleteFailure.connectionStringEncrypted ===
          dedicatedEncrypted,
      { deleteFailed, retainedAfterDeleteFailure }
    )

    const sharedRepo = new MemoryRepository()
    sharedRepo.seedRegistry({
      workspaceId: W1,
      storageMode: "SHARED",
      status: "active",
      neonProjectId: null,
      neonBranchId: null,
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: null,
      schemaVersion: 1,
      provisionedAt: null,
      retainedUntil: null,
      lastError: null,
    })
    const retainShared = await retainPremiumTenant(
      { workspaceId: W1 },
      baseDeps(sharedRepo, fakeNeon(), new FakeMover())
    )
    check(
      "retention refuses a workspace that is not on dedicated storage",
      !retainShared.ok &&
        retainShared.outcome === "not_eligible" &&
        retainShared.code === "not_dedicated",
      retainShared
    )

    resetClock()
    const purgeGraceRepo = new MemoryRepository()
    purgeGraceRepo.seedRegistry({
      workspaceId: W1,
      storageMode: "DEDICATED",
      status: "active",
      neonProjectId: "proj-purge-grace",
      neonBranchId: "br",
      region: "aws-ap-southeast-1",
      connectionStringEncrypted: dedicatedEncrypted,
      schemaVersion: 1,
      provisionedAt: "2026-12-23T00:00:00.000Z",
      retainedUntil: null,
      lastError: null,
    })
    const purgeGrace = await purgeSharedBusinessCopy(
      { workspaceId: W1, confirmVerified: true, confirmPurge: true },
      baseDeps(purgeGraceRepo, fakeNeon(), new FakeMover())
    )
    const purgeNoVerifyRepo = new MemoryRepository()
    purgeNoVerifyRepo.seedRegistry({
      ...retainedRegistry,
      storageMode: "DEDICATED",
      status: "active",
      neonProjectId: "proj-purge-noverify",
    })
    const purgeNoVerify = await purgeSharedBusinessCopy(
      { workspaceId: W1, confirmVerified: true, confirmPurge: true },
      baseDeps(purgeNoVerifyRepo, fakeNeon(), new FakeMover())
    )
    check(
      "shared-copy purge refuses before the grace period or without a verification record",
      !purgeGrace.ok &&
        purgeGrace.code === "grace_not_elapsed" &&
        !purgeNoVerify.ok &&
        purgeNoVerify.code === "verification_missing",
      { purgeGrace, purgeNoVerify }
    )

    // -----------------------------------------------------------------------
    // Admin reads never select connection_string_encrypted
    // -----------------------------------------------------------------------
    const adminSql: string[] = []
    const adminClient: QueryClient = {
      async query(text) {
        adminSql.push(text)
        if (text.includes("is_platform_admin(")) {
          return { rows: [{ is_platform_admin: true }] }
        }
        if (text.includes("from public.tenant_databases td")) {
          return {
            rows: [
              {
                workspace_id: W1,
                storage_mode: "DEDICATED",
                provisioning_status: "READY",
                status: "retained",
                schema_version: 1,
                region: "aws-ap-southeast-1",
                provisioned_at: null,
                retained_until: new Date("2026-12-25T00:00:00.000Z"),
                last_migrated_at: null,
                last_verified_at: null,
                last_health_at: null,
                last_error: null,
                workspace_name: "One",
                workspace_slug: "one",
              },
            ],
          }
        }
        if (text.includes("from public.provisioning_jobs")) {
          return {
            rows: [
              {
                id: "job-1",
                kind: "upgrade",
                status: "failed",
                current_step: "copy_rows",
                attempts: 2,
                error_code: "copy_rows_failed",
                error_detail: "boom",
                created_at: new Date("2026-12-24T00:00:00.000Z"),
                completed_at: null,
              },
            ],
          }
        }
        if (text.includes("from public.tenant_operations")) {
          return { rows: [] }
        }
        if (text.includes("count(*)")) {
          return { rows: [{ c: 1 }] }
        }
        return { rows: [] }
      },
    }
    const tenantList = await listTenantsFromDb(adminClient, {})
    const tenantDetail = await getTenantDetailFromDb(adminClient, W1)
    const modeSqlIndex = adminSql.length
    const modeClient: QueryClient = {
      async query(text) {
        adminSql.push(text)
        return { rows: [{ storage_mode: "DEDICATED" }] }
      },
    }
    await resolveTenantModeFromDb(modeClient, W1)
    check(
      "admin tenant list/detail and tenant-mode reads never select connection_string_encrypted",
      tenantList.tenants[0]?.status === "retained" &&
        tenantList.tenants[0]?.retainedUntil === "2026-12-25T00:00:00.000Z" &&
        tenantDetail?.tenant.retainedUntil === "2026-12-25T00:00:00.000Z" &&
        tenantDetail.provisioningJobs.length === 1 &&
        tenantDetail.provisioningJobs[0]?.status === "failed" &&
        adminSql.every((sql) => !sql.includes("connection_string_encrypted")) &&
        adminSql.slice(modeSqlIndex).every((sql) => !sql.includes("connection_string_encrypted")),
      { list: tenantList.tenants[0], detail: tenantDetail, sqlCount: adminSql.length }
    )

    // -----------------------------------------------------------------------
    // Tenant schema is business-only; migration files load
    // -----------------------------------------------------------------------
    const tenantSchema = readFileSync(
      join(ROOT, "db/tenant-migrations/0001_business_schema.sql"),
      "utf8"
    )
    const createdTables = [
      ...tenantSchema.matchAll(/^create table public\."?([a-z_]+)"?/gim),
    ].map((match) => match[1])
    const migrationFiles = loadTenantMigrationFiles()
    const courierTables = [
      "store_courier_integrations",
      "courier_consignments",
      "courier_webhook_events",
      "courier_audit_events",
    ]

    check(
      "tenant schema contains every business table including courier and no auth/control tables",
      createdTables.length === BUSINESS_TABLE_NAMES.length &&
        BUSINESS_TABLE_NAMES.every((name) => createdTables.includes(name)) &&
        courierTables.every((name) => createdTables.includes(name)) &&
        !["auth_users", "workspaces", "profiles", "plans", "tenant_databases"].some(
          (name) => createdTables.includes(name)
        ) &&
        migrationFiles.length === 1 &&
        migrationFiles[0]?.name === "0001_business_schema.sql",
      createdTables
    )

    check(
      "tenant schema carries courier enum, provider credential columns and the final provider check",
      tenantSchema.includes("create type public.courier_status as enum") &&
        tenantSchema.includes('"username_ciphertext" text') &&
        tenantSchema.includes('"password_ciphertext" text') &&
        tenantSchema.includes("(\"provider\" = 'PATHAO'") &&
        tenantSchema.includes("(\"provider\" = 'REDX'") &&
        !tenantSchema.includes(
          'or ("api_key_ciphertext" is not null and "secret_key_ciphertext" is not null)'
        ),
      {
        courierStatus: tenantSchema.includes("create type public.courier_status as enum"),
        username: tenantSchema.includes('"username_ciphertext" text'),
      }
    )

    // -----------------------------------------------------------------------
    // Default data mover wiring (no DB calls at import)
    // -----------------------------------------------------------------------
    const defaultMover = createDefaultTenantDataMover()
    check(
      "default tenant data mover wires migrate/copy/verify methods without touching a DB",
      typeof defaultMover.migrate === "function" &&
        typeof defaultMover.copyToTenant === "function" &&
        typeof defaultMover.verifyOnTenant === "function" &&
        typeof defaultMover.copyToShared === "function" &&
        typeof defaultMover.verifyOnShared === "function" &&
        typeof createDefaultTenantDataMover === "function"
    )
  } finally {
    if (originalKey === undefined) delete process.env.TENANT_DB_ENCRYPTION_KEY
    else process.env.TENANT_DB_ENCRYPTION_KEY = originalKey
    if (originalApiKey === undefined) delete process.env.NEON_API_KEY
    else process.env.NEON_API_KEY = originalApiKey
    if (originalOrg === undefined) delete process.env.NEON_ORG_ID
    else process.env.NEON_ORG_ID = originalOrg
    if (originalRegion === undefined) delete process.env.NEON_REGION
    else process.env.NEON_REGION = originalRegion
    if (originalLimit === undefined) delete process.env.NEON_PROJECT_LIMIT
    else process.env.NEON_PROJECT_LIMIT = originalLimit
  }

  finish("premium-neon")
}

type neonErrorShape = Error & { status?: number; code?: string }

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
