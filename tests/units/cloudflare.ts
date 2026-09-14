/**
 * The Cloudflare for SaaS adapter.
 *
 * Pure - `fetch` is stubbed. What matters here is the translation: the request
 * Cloudflare expects, the three states the dashboard shows mapped from its SSL
 * statuses, and the guarantee that the token never appears in an error a log or
 * an operator could read.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  cloudflareConfigured,
  createCustomHostname,
  deleteCustomHostname,
  getCustomHostname,
} from "../../lib/domains/cloudflare.ts"

const { check, finish } = createChecker()

const TOKEN = "cf-token-do-not-log"
const ZONE = "zone-test"

type Call = { url: string; method: string; body: string; authorization: string }

function stubFetch(response: {
  status?: number
  body?: unknown
}): { calls: Call[]; restore: () => void } {
  const calls: Call[] = []
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      body: String(init?.body ?? ""),
      authorization: String(
        (init?.headers as Record<string, string> | undefined)?.authorization ?? ""
      ),
    })

    return new Response(JSON.stringify(response.body ?? {}), {
      status: response.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch

  return { calls, restore: () => (globalThis.fetch = originalFetch) }
}

async function main() {
  const originalToken = process.env.CLOUDFLARE_API_TOKEN
  const originalZone = process.env.CLOUDFLARE_ZONE_ID

  // --- Not configured ------------------------------------------------------

  delete process.env.CLOUDFLARE_API_TOKEN
  delete process.env.CLOUDFLARE_ZONE_ID

  check("no credentials means not configured", !cloudflareConfigured())

  const unconfigured = await createCustomHostname("shop.example.com")

  check(
    "an unconfigured deployment reports it rather than throwing",
    unconfigured.ok === false &&
      unconfigured.error.includes("not configured"),
    unconfigured
  )

  process.env.CLOUDFLARE_API_TOKEN = TOKEN
  process.env.CLOUDFLARE_ZONE_ID = ZONE

  check("both credentials present means configured", cloudflareConfigured())

  // --- Creating ------------------------------------------------------------

  const created = stubFetch({
    body: {
      success: true,
      result: { id: "host-1", status: "pending", ssl: { status: "pending_validation" } },
    },
  })

  const create = await createCustomHostname("shop.example.com")
  const call = created.calls[0]

  check(
    "the hostname is created in the zone with a DV certificate over http",
    call?.url.endsWith(`/zones/${ZONE}/custom_hostnames`) &&
      call?.method === "POST" &&
      JSON.parse(call.body).hostname === "shop.example.com" &&
      JSON.parse(call.body).ssl.method === "http" &&
      JSON.parse(call.body).ssl.type === "dv",
    call
  )

  check(
    "the token is sent as a bearer credential",
    call?.authorization === `Bearer ${TOKEN}`,
    call?.authorization.replace(TOKEN, "[token]")
  )

  check(
    "a pending certificate is reported as pending, not failed",
    create.ok === true &&
      create.state.providerReference === "host-1" &&
      create.state.certificateStatus === "PENDING",
    create
  )

  created.restore()

  // --- Certificate state mapping -------------------------------------------

  for (const [ssl, expected] of [
    ["active", "ACTIVE"],
    ["pending_issuance", "PENDING"],
    ["", "PENDING"],
    // A provider status the adapter has never seen is not a failure.
    ["something_new", "PENDING"],
    ["validation_timed_out", "FAILED"],
    ["expired", "FAILED"],
  ] as const) {
    const stub = stubFetch({ body: { success: true, result: { id: "h", ssl: { status: ssl } } } })
    const result = await getCustomHostname("h")
    stub.restore()

    check(
      `an SSL status of "${ssl}" maps to ${expected}`,
      result.ok === true && result.state.certificateStatus === expected,
      result
    )
  }

  // --- Provider errors -----------------------------------------------------

  const refused = stubFetch({
    status: 403,
    body: { success: false, errors: [{ message: "Authentication error" }] },
  })

  const refusedResult = await createCustomHostname("shop.example.com")
  refused.restore()

  check(
    "a provider error carries Cloudflare's message",
    refusedResult.ok === false &&
      refusedResult.error.includes("Authentication error") &&
      refusedResult.error.includes("403"),
    refusedResult
  )

  check(
    "the token never appears in an error",
    refusedResult.ok === false && !refusedResult.error.includes(TOKEN),
    refusedResult
  )

  // --- Removing ------------------------------------------------------------

  const removed = stubFetch({ body: { success: true, result: null } })
  const removeResult = await deleteCustomHostname("host/1")
  const removeCall = removed.calls[0]
  removed.restore()

  check(
    "removal addresses the hostname by its id, escaped",
    removeResult.ok === true && removeCall?.method === "DELETE" && removeCall.url.includes("host%2F1"),
    { result: removeResult, url: removeCall?.url }
  )

  // --- Network failure -----------------------------------------------------

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error("network unreachable")
  }) as typeof fetch

  const failed = await createCustomHostname("shop.example.com")
  globalThis.fetch = originalFetch

  check(
    "a network failure is returned as a retryable error",
    failed.ok === false && failed.error.includes("network unreachable"),
    failed
  )

  // --- Restore -------------------------------------------------------------

  if (originalToken === undefined) {
    delete process.env.CLOUDFLARE_API_TOKEN
  } else {
    process.env.CLOUDFLARE_API_TOKEN = originalToken
  }

  if (originalZone === undefined) {
    delete process.env.CLOUDFLARE_ZONE_ID
  } else {
    process.env.CLOUDFLARE_ZONE_ID = originalZone
  }

  finish("cloudflare")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
