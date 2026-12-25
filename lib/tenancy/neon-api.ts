import { safeErrorMessage } from "../observability/redact"

/**
 * Typed Neon API v2 client for premium tenant database provisioning.
 *
 * Everything provider-shape-specific is isolated in this adapter so the
 * provisioning flow does not depend on Neon's JSON details. Tests inject a fake
 * `fetch`; no live Neon call runs without NEON_API_KEY.
 *
 * API assumptions (verify once against a live key before first production run):
 *   - Base URL is https://console.neon.tech/api/v2 with Bearer auth.
 *   - POST /projects accepts `{ project: { name, region_id, org_id? } }` and
 *     returns `{ project, connection_uris, branches, databases, roles }`.
 *   - GET /projects/{id}/connection_uri?branch_id=&database_name=&role_name=&pooled=
 *     returns `{ uri }`.
 *   - Branch/database/role endpoints live under
 *     /projects/{id}/branches/{branch_id}/{databases|roles}.
 *   - Project listing is GET /projects with `org_id`, `limit`, `cursor`, and
 *     returns `{ projects, pagination?: { cursor? } }`.
 *   - Project deletion is DELETE /projects/{id}; suspension is per compute
 *     endpoint (GET /projects/{id}/endpoints then POST .../suspend).
 *
 * Retries: only 429 and 5xx responses are retried, with exponential backoff.
 * Other 4xx responses, timeouts and network failures fail fast. Errors never
 * include the API key or a connection URI.
 */

export const DEFAULT_NEON_REGION = "aws-ap-southeast-1"
export const DEFAULT_NEON_PROJECT_LIMIT = 100
export const NEON_API_BASE_URL = "https://console.neon.tech/api/v2"

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_RETRY_BASE_MS = 250
const MAX_RETRY_DELAY_MS = 5_000
const MAX_ERROR_BODY_LENGTH = 300

export class NeonConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "NeonConfigurationError"
  }
}

export class NeonApiError extends Error {
  status: number | null
  code: string
  retryable: boolean

  constructor(
    message: string,
    options: { status?: number | null; code: string; retryable?: boolean } = {
      code: "neon_request_failed",
    }
  ) {
    super(message)
    this.name = "NeonApiError"
    this.status = options.status ?? null
    this.code = options.code
    this.retryable = options.retryable === true
  }
}

export type NeonProject = {
  id: string
  name: string
  region_id: string
  org_id?: string | null
}

export type NeonBranch = {
  id: string
  name?: string | null
  project_id?: string
}

export type NeonConnectionUri = {
  connectionUri: string
  branchId: string
  databaseName: string
  roleName: string
}

export type CreateProjectInput = {
  name: string
  regionId?: string
  orgId?: string | null
  pgVersion?: number
}

export type NeonClientConfig = {
  apiKey: string
  orgId?: string | null
  region: string
  baseUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
  maxRetries?: number
  retryBaseDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>

export type NeonProvisioningApi = {
  listProjects(options?: { orgId?: string | null }): Promise<NeonProject[]>
  createProject(input: CreateProjectInput): Promise<NeonConnectionUri & { project: NeonProject }>
  resolveProjectConnection(
    projectId: string,
    branchId?: string | null
  ): Promise<NeonConnectionUri & { project: NeonProject }>
  getProject(projectId: string): Promise<NeonProject>
  deleteProject(projectId: string): Promise<boolean>
  suspendProject(projectId: string): Promise<number>
}

export type NeonClient = NeonProvisioningApi & {
  config: NeonClientConfig
  listBranches(projectId: string): Promise<NeonBranch[]>
  createBranch(
    projectId: string,
    input?: { name?: string; parentId?: string | null }
  ): Promise<NeonBranch>
  createDatabase(
    projectId: string,
    branchId: string,
    input: { name: string; ownerName: string }
  ): Promise<{ name: string; ownerName: string }>
  createRole(
    projectId: string,
    branchId: string,
    input: { name: string }
  ): Promise<{ name: string; password?: string }>
  getConnectionUri(
    projectId: string,
    input: {
      branchId: string
      databaseName: string
      roleName: string
      pooled?: boolean
    }
  ): Promise<string>
}

export function neonRegionFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.NEON_REGION?.trim() || DEFAULT_NEON_REGION
}

export function neonProjectLimitFromEnv(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.NEON_PROJECT_LIMIT?.trim()

  if (!raw) {
    return DEFAULT_NEON_PROJECT_LIMIT
  }

  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_NEON_PROJECT_LIMIT
}

export function neonConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): NeonClientConfig {
  const apiKey = env.NEON_API_KEY?.trim()

  if (!apiKey) {
    throw new NeonConfigurationError(
      "NEON_API_KEY is not set. Premium tenant provisioning is unavailable until the operator enters it."
    )
  }

  return {
    apiKey,
    orgId: env.NEON_ORG_ID?.trim() || null,
    region: neonRegionFromEnv(env),
  }
}

export function neonClientFromEnv(
  options: Partial<NeonClientConfig> = {},
  env: NodeJS.ProcessEnv = process.env
): NeonClient {
  const config = neonConfigFromEnv(env)

  return createNeonClient({
    ...config,
    orgId: config.orgId ?? null,
    ...options,
  })
}

function sanitizeText(text: string, apiKey: string): string {
  const withoutKey = apiKey ? text.replaceAll(apiKey, "[neon-api-key]") : text
  const withoutUri = withoutKey.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[connection-uri]")
  const redacted = safeErrorMessage(withoutUri)
  return redacted.length > MAX_ERROR_BODY_LENGTH
    ? `${redacted.slice(0, MAX_ERROR_BODY_LENGTH)}…`
    : redacted
}

function codeForStatus(status: number): { code: string; retryable: boolean } {
  if (status === 400 || status === 422) {
    return { code: "neon_validation_failed", retryable: false }
  }
  if (status === 401 || status === 403) {
    return { code: "neon_unauthorized", retryable: false }
  }
  if (status === 404) {
    return { code: "neon_not_found", retryable: false }
  }
  if (status === 409) {
    return { code: "neon_conflict", retryable: false }
  }
  if (status === 429) {
    return { code: "neon_rate_limited", retryable: true }
  }
  if (status >= 500) {
    return { code: "neon_server_error", retryable: true }
  }
  return { code: "neon_request_failed", retryable: false }
}

function parseJsonBody(text: string): Record<string, unknown> {
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {}
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function parseProject(value: unknown): NeonProject {
  const project = asRecord(value)
  const id = stringOrNull(project.id)
  if (!id) {
    throw new NeonApiError("Neon returned a project without an id.", {
      code: "neon_invalid_response",
    })
  }
  return {
    id,
    name: stringOrNull(project.name) ?? "",
    region_id: stringOrNull(project.region_id) ?? "",
    org_id: stringOrNull(project.org_id),
  }
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createNeonClient(config: NeonClientConfig): NeonClient {
  if (!config.apiKey?.trim()) {
    throw new NeonConfigurationError("A Neon API key is required.")
  }

  const apiKey = config.apiKey.trim()
  const baseUrl = (config.baseUrl ?? NEON_API_BASE_URL).replace(/\/+$/, "")
  const fetchImpl =
    config.fetchImpl ??
    ((input: string | URL | Request, init?: RequestInit) => fetch(input, init))
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES
  const retryBaseDelayMs = config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS
  const sleep = config.sleep ?? sleepDefault

  async function request(
    method: string,
    path: string,
    body?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    let attempt = 0

    while (true) {
      let response: Response

      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: "application/json",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        const name = error instanceof Error ? error.name : ""
        if (name === "TimeoutError" || name === "AbortError") {
          throw new NeonApiError("The Neon API request timed out.", {
            status: null,
            code: "neon_timeout",
            retryable: false,
          })
        }
        throw new NeonApiError(
          `Could not reach the Neon API: ${sanitizeText(
            error instanceof Error ? error.message : String(error),
            apiKey
          )}`,
          { status: null, code: "neon_network_error", retryable: false }
        )
      }

      const text = await response.text().catch(() => "")

      if (response.ok) {
        return parseJsonBody(text)
      }

      const mapped = codeForStatus(response.status)
      const detail = sanitizeText(text, apiKey)

      if (mapped.retryable && attempt < maxRetries) {
        const delay = Math.min(
          retryBaseDelayMs * 2 ** attempt,
          MAX_RETRY_DELAY_MS
        )
        attempt += 1
        await sleep(delay)
        continue
      }

      throw new NeonApiError(
        `Neon API ${method} ${path.split("?")[0]} failed (${response.status}): ${detail || mapped.code}`,
        {
          status: response.status,
          code: mapped.code,
          retryable: mapped.retryable,
        }
      )
    }
  }

  async function getConnectionUri(
    projectId: string,
    input: {
      branchId: string
      databaseName: string
      roleName: string
      pooled?: boolean
    }
  ): Promise<string> {
    const params = new URLSearchParams({
      branch_id: input.branchId,
      database_name: input.databaseName,
      role_name: input.roleName,
      pooled: input.pooled ? "true" : "false",
    })
    const body = await request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/connection_uri?${params.toString()}`
    )
    const uri = stringOrNull(body.uri)
    if (!uri) {
      throw new NeonApiError("Neon returned no connection URI.", {
        code: "neon_invalid_response",
      })
    }
    return uri
  }

  async function listBranches(projectId: string): Promise<NeonBranch[]> {
    const body = await request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/branches`
    )
    const branches = Array.isArray(body.branches) ? body.branches : []
    return branches
      .map((entry) => asRecord(entry))
      .map((branch) => ({
        id: stringOrNull(branch.id) ?? "",
        name: stringOrNull(branch.name),
        project_id: stringOrNull(branch.project_id) ?? undefined,
      }))
      .filter((branch) => branch.id.length > 0)
  }

  async function resolveProjectConnection(
    projectId: string,
    branchId?: string | null
  ): Promise<NeonConnectionUri & { project: NeonProject }> {
    const project = await getProject(projectId)
    const branches = await listBranches(projectId)
    const resolvedBranchId = branchId ?? branches[0]?.id
    if (!resolvedBranchId) {
      throw new NeonApiError("Neon project has no branch.", {
        code: "neon_invalid_response",
      })
    }

    const databasesBody = await request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(resolvedBranchId)}/databases`
    )
    const rolesBody = await request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(resolvedBranchId)}/roles`
    )
    const databases = Array.isArray(databasesBody.databases)
      ? databasesBody.databases.map(asRecord)
      : []
    const roles = Array.isArray(rolesBody.roles)
      ? rolesBody.roles.map(asRecord)
      : []

    const database =
      databases.find((entry) => stringOrNull(entry.name) === "neondb") ??
      databases[0]
    const databaseName = stringOrNull(database?.name) ?? "neondb"
    const ownerName = stringOrNull(database?.owner_name)
    const role =
      roles.find((entry) => stringOrNull(entry.name) === ownerName) ??
      roles.find((entry) => stringOrNull(entry.name) === "neondb_owner") ??
      roles[0]
    const roleName = stringOrNull(role?.name) ?? ownerName ?? "neondb_owner"

    const connectionUri = await getConnectionUri(projectId, {
      branchId: resolvedBranchId,
      databaseName,
      roleName,
      pooled: false,
    })

    return {
      project,
      connectionUri,
      branchId: resolvedBranchId,
      databaseName,
      roleName,
    }
  }

  async function createProject(
    input: CreateProjectInput
  ): Promise<NeonConnectionUri & { project: NeonProject }> {
    const projectBody: Record<string, unknown> = {
      name: input.name,
      region_id: input.regionId ?? config.region,
    }
    const orgId = input.orgId ?? config.orgId ?? null
    if (orgId) projectBody.org_id = orgId
    if (input.pgVersion) projectBody.pg_version = input.pgVersion

    const body = await request("POST", "/projects", { project: projectBody })
    const project = parseProject(body.project)

    const uris = Array.isArray(body.connection_uris)
      ? body.connection_uris.map(asRecord)
      : []
    const firstUri = uris[0]
    const connectionUri = stringOrNull(firstUri?.connection_uri)
    const branchId = stringOrNull(firstUri?.branch_id)
    const databaseName = stringOrNull(firstUri?.database_name)
    const roleName = stringOrNull(firstUri?.role_name)

    if (connectionUri && branchId && databaseName && roleName) {
      return { project, connectionUri, branchId, databaseName, roleName }
    }

    return resolveProjectConnection(project.id, branchId)
  }

  async function getProject(projectId: string): Promise<NeonProject> {
    const body = await request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}`
    )
    return parseProject(body.project)
  }

  async function listProjects(options: {
    orgId?: string | null
  } = {}): Promise<NeonProject[]> {
    const projects: NeonProject[] = []
    let cursor: string | null = null
    const seen = new Set<string>()

    for (let page = 0; page < 50; page += 1) {
      const params = new URLSearchParams({ limit: "400" })
      const orgId = options.orgId ?? config.orgId ?? null
      if (orgId) params.set("org_id", orgId)
      if (cursor) params.set("cursor", cursor)

      const body = await request("GET", `/projects?${params.toString()}`)
      const pageProjects = Array.isArray(body.projects) ? body.projects : []
      for (const entry of pageProjects) {
        projects.push(parseProject(entry))
      }

      const pagination = asRecord(body.pagination)
      const next = stringOrNull(pagination.cursor) ?? stringOrNull(pagination.next)
      if (!next || seen.has(next)) break
      seen.add(next)
      cursor = next
    }

    return projects
  }

  async function createBranch(
    projectId: string,
    input: { name?: string; parentId?: string | null } = {}
  ): Promise<NeonBranch> {
    const branch: Record<string, unknown> = {}
    if (input.name) branch.name = input.name
    if (input.parentId) branch.parent_id = input.parentId

    const body = await request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/branches`,
      { branch }
    )
    return {
      id: stringOrNull(asRecord(body.branch).id) ?? "",
      name: stringOrNull(asRecord(body.branch).name),
    }
  }

  async function createDatabase(
    projectId: string,
    branchId: string,
    input: { name: string; ownerName: string }
  ): Promise<{ name: string; ownerName: string }> {
    const body = await request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/databases`,
      { database: { name: input.name, owner_name: input.ownerName } }
    )
    const database = asRecord(body.database)
    return {
      name: stringOrNull(database.name) ?? input.name,
      ownerName: stringOrNull(database.owner_name) ?? input.ownerName,
    }
  }

  async function createRole(
    projectId: string,
    branchId: string,
    input: { name: string }
  ): Promise<{ name: string; password?: string }> {
    const body = await request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/roles`,
      { role: { name: input.name } }
    )
    const role = asRecord(body.role)
    return {
      name: stringOrNull(role.name) ?? input.name,
      password: stringOrNull(role.password) ?? undefined,
    }
  }

  async function deleteProject(projectId: string): Promise<boolean> {
    await request("DELETE", `/projects/${encodeURIComponent(projectId)}`)
    return true
  }

  async function suspendProject(projectId: string): Promise<number> {
    const body = await request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/endpoints`
    )
    const endpoints = Array.isArray(body.endpoints)
      ? body.endpoints.map(asRecord)
      : []
    let suspended = 0
    for (const endpoint of endpoints) {
      const id = stringOrNull(endpoint.id)
      if (!id) continue
      await request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/endpoints/${encodeURIComponent(id)}/suspend`
      )
      suspended += 1
    }
    return suspended
  }

  return {
    config,
    listProjects,
    createProject,
    resolveProjectConnection,
    getProject,
    listBranches,
    createBranch,
    createDatabase,
    createRole,
    getConnectionUri,
    deleteProject,
    suspendProject,
  }
}
