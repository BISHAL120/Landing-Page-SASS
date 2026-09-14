/**
 * DNS lookups for custom-domain verification (requirement 14.2).
 *
 * Ownership is proved by a TXT record only the domain's owner can publish, and
 * routing by a CNAME pointing the hostname at the platform. The lookups go over
 * DNS-over-HTTPS so they work the same in a Worker and on a laptop, and never
 * depend on the resolver the deployment happens to have.
 *
 * Both checks are required. A TXT record alone proves ownership but not that
 * traffic arrives; a CNAME alone could be pointed at the platform by somebody
 * who does not control the domain.
 */

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query"
const LOOKUP_TIMEOUT_MS = 5_000

/**
 * Where a merchant points their CNAME.
 *
 * A deployment value, because it is the platform's own fallback origin and
 * changes with the Cloudflare account rather than with the code.
 */
export const DOMAIN_CNAME_TARGET =
  process.env.DOMAIN_CNAME_TARGET?.trim() || "cname.bikry.store"

/** The TXT name a merchant publishes to prove ownership. */
export function challengeRecordName(hostname: string): string {
  return `_bikry-challenge.${hostname}`
}

type DohAnswer = { name: string; type: number; data: string }

async function query(name: string, type: string): Promise<DohAnswer[]> {
  const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`

  const response = await fetch(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  })

  if (!response.ok) {
    throw new Error(`DNS lookup failed (${response.status})`)
  }

  const body = (await response.json()) as { Answer?: DohAnswer[] }

  return body.Answer ?? []
}

/** TXT values, unquoted. A record is returned as `"value"` by most resolvers. */
async function txtValues(name: string): Promise<string[]> {
  const answers = await query(name, "TXT")

  return answers
    .map((answer) => answer.data.replace(/^"|"$/g, "").trim())
    .filter(Boolean)
}

async function cnameValues(name: string): Promise<string[]> {
  const answers = await query(name, "CNAME")

  return answers
    .map((answer) => answer.data.toLowerCase().replace(/\.$/, ""))
    .filter(Boolean)
}

export type DomainCheck = {
  /** True only when ownership and routing are both proved. */
  ok: boolean
  /** What to tell the merchant, whether it passed or not. */
  detail: string
}

export async function checkCustomDomain({
  hostname,
  token,
}: {
  hostname: string
  token: string
}): Promise<DomainCheck> {
  const normalized = hostname.toLowerCase().replace(/\.$/, "")

  let txt: string[]
  let cname: string[]

  try {
    ;[txt, cname] = await Promise.all([
      txtValues(challengeRecordName(normalized)),
      cnameValues(normalized),
    ])
  } catch (error) {
    return {
      ok: false,
      detail:
        error instanceof Error
          ? `The DNS lookup failed: ${error.message}`
          : "The DNS lookup failed",
    }
  }

  const ownsDomain = txt.includes(token)

  if (!ownsDomain) {
    return {
      ok: false,
      detail: `Add a TXT record at ${challengeRecordName(normalized)} with the value ${token}.`,
    }
  }

  const routesToPlatform = cname.some(
    (value) => value === DOMAIN_CNAME_TARGET.toLowerCase()
  )

  if (!routesToPlatform) {
    return {
      ok: false,
      detail: `Ownership confirmed. Now add a CNAME from ${normalized} to ${DOMAIN_CNAME_TARGET}.`,
    }
  }

  return {
    ok: true,
    detail: "Ownership and routing both check out.",
  }
}
