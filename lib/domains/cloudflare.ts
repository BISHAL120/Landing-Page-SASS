/**
 * The Cloudflare for SaaS adapter (requirement 14.2).
 *
 * Creating a custom hostname is what makes a verified domain actually serve: the
 * registry entry only says the merchant owns the name and points it here, while
 * the provider issues the certificate that completes a TLS handshake. Until this
 * runs, a "verified" domain resolves in the database and nowhere else.
 *
 * The token is a bearer credential scoped to SSL and Certificates. It is never
 * logged and never returned in an error: failures carry Cloudflare's own message
 * and the HTTP status, which is what an operator needs to act on.
 */

const API_BASE = "https://api.cloudflare.com/client/v4"
const REQUEST_TIMEOUT_MS = 15_000

/** Whether this deployment can provision. Absent config is a no-op, not a fault. */
export function cloudflareConfigured(): boolean {
  return Boolean(
    process.env.CLOUDFLARE_API_TOKEN?.trim() &&
      process.env.CLOUDFLARE_ZONE_ID?.trim()
  )
}

export type CertificateStatus = "PENDING" | "ACTIVE" | "FAILED"

export type CustomHostnameState = {
  /** Cloudflare's id for the hostname, kept so it can be queried or removed. */
  providerReference: string
  /** Cloudflare's own hostname state, for diagnostics. */
  hostnameStatus: string
  certificateStatus: CertificateStatus
}

type CloudflareBody<T> = {
  success?: boolean
  result?: T
  errors?: { message?: string }[]
}

/**
 * The SSL states that mean the certificate will not arrive on its own.
 *
 * An allow-list rather than "anything that is not pending": a status this adapter
 * has not seen yet is not evidence of failure, and reporting it as one would page
 * somebody the first time the provider adds a string.
 */
const CERTIFICATE_FAILURES = new Set([
  "expired",
  "deleted",
  "validation_timed_out",
  "validation_failed",
  "client_disabled",
  "certificate_error",
])

/**
 * Cloudflare's SSL state, mapped onto the three the dashboard shows.
 *
 * Everything that is not active and not a known failure is PENDING, including
 * the empty string and anything unrecognised.
 */
function certificateFrom(sslStatus: unknown): CertificateStatus {
  const status = typeof sslStatus === "string" ? sslStatus.toLowerCase() : ""

  if (status === "active") {
    return "ACTIVE"
  }

  return CERTIFICATE_FAILURES.has(status) ? "FAILED" : "PENDING"
}

/** Cloudflare's message, without anything that could carry the token. */
function providerError(status: number, body: CloudflareBody<unknown> | null): string {
  const message = body?.errors?.[0]?.message

  return typeof message === "string" && message.length > 0
    ? `Cloudflare ${status}: ${message}`
    : `Cloudflare ${status}: the request was refused`
}

async function request<T>(
  path: string,
  init?: RequestInit
): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim()
  const zone = process.env.CLOUDFLARE_ZONE_ID?.trim()

  if (!token || !zone) {
    return { ok: false, error: "Cloudflare is not configured on this deployment" }
  }

  try {
    const response = await fetch(`${API_BASE}/zones/${zone}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: init?.body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    let body: CloudflareBody<T> | null = null

    try {
      body = (await response.json()) as CloudflareBody<T>
    } catch {
      // A non-JSON body is reported through the status below.
      body = null
    }

    if (!response.ok || body?.success === false) {
      return { ok: false, error: providerError(response.status, body) }
    }

    return { ok: true, result: body?.result as T }
  } catch (error) {
    // A timeout or network fault is retryable, and reported as such.
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

type RawHostname = {
  id?: string
  status?: string
  ssl?: { status?: string }
}

function toState(raw: RawHostname | undefined): CustomHostnameState | null {
  if (!raw || typeof raw.id !== "string") {
    return null
  }

  return {
    providerReference: raw.id,
    hostnameStatus: typeof raw.status === "string" ? raw.status : "unknown",
    certificateStatus: certificateFrom(raw.ssl?.status),
  }
}

/**
 * Registers a hostname and starts its certificate.
 *
 * `http` validation is what the DNS setup already supports: the merchant's CNAME
 * points at the platform, so Cloudflare can complete the challenge without them
 * publishing anything further.
 */
export async function createCustomHostname(
  hostname: string
): Promise<{ ok: true; state: CustomHostnameState } | { ok: false; error: string }> {
  const response = await request<RawHostname>("/custom_hostnames", {
    method: "POST",
    body: JSON.stringify({ hostname, ssl: { method: "http", type: "dv" } }),
  })

  if (!response.ok) {
    return response
  }

  const state = toState(response.result)

  return state
    ? { ok: true, state }
    : { ok: false, error: "Cloudflare accepted the hostname but returned no id" }
}

/** The current state of a hostname, for a status refresh. */
export async function getCustomHostname(
  providerReference: string
): Promise<{ ok: true; state: CustomHostnameState } | { ok: false; error: string }> {
  const response = await request<RawHostname>(
    `/custom_hostnames/${encodeURIComponent(providerReference)}`
  )

  if (!response.ok) {
    return response
  }

  const state = toState(response.result)

  return state
    ? { ok: true, state }
    : { ok: false, error: "Cloudflare returned no hostname" }
}

/** Removes a hostname and its certificate. A missing one is already removed. */
export async function deleteCustomHostname(
  providerReference: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await request<unknown>(
    `/custom_hostnames/${encodeURIComponent(providerReference)}`,
    { method: "DELETE" }
  )

  return response.ok ? { ok: true } : response
}
