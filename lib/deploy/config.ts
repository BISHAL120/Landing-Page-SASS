/**
 * Deployment configuration checks.
 *
 * Every value here fails quietly when it is wrong: a Worker name that does not
 * match its self-reference binding resolves to nothing, a missing
 * `MAINTENANCE_SECRET` closes the sweep instead of opening it, and a
 * `NEXT_PUBLIC_SITE_URL` still pointing at localhost produces auth emails and
 * payment return URLs that work on one machine and nowhere else. None of that
 * surfaces as an error - the feature simply does nothing.
 *
 * So the checks are explicit and run before a deploy (`pnpm check:config`) and
 * in the test suite, which is what keeps the invariant from drifting.
 *
 * Shared between the CLI and the tests rather than living in the script, so the
 * assertion the tests make is the same one the deploy runs.
 */

export type WranglerConfig = {
  name?: string
  services?: { binding?: string; service?: string }[]
  r2_buckets?: { binding?: string; bucket_name?: string }[]
  vars?: Record<string, string>
  queues?: {
    producers?: { queue?: string }[]
    consumers?: { queue?: string; dead_letter_queue?: string }[]
  }
}

export type ConfigIssue = {
  level: "error" | "warn"
  message: string
}

/** Secrets each Worker cannot work without. */
export const REQUIRED_SECRETS: Record<"app" | "consumer", string[]> = {
  app: [
    // Checkout and every payment callback run as the service role.
    "SUPABASE_SERVICE_ROLE_KEY",
    // Guards the maintenance sweep and the health check. Unset means closed,
    // so the sweeps silently never run.
    "MAINTENANCE_SECRET",
    // Encrypts each store's Conversions API token. Unset means every conversion
    // delivery fails at decryption.
    "CONVERSION_TOKEN_KEY",
    // Cloudflare for SaaS. Unset means custom domains never get a certificate.
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ZONE_ID",
  ],
  consumer: [
    "SUPABASE_SERVICE_ROLE_KEY",
    // The consumer reads the header the producer names; a mismatch means no
    // notification and no conversion is ever delivered.
    "CONVERSION_TOKEN_KEY",
    "RESEND_API_KEY",
    "EMAIL_SENDER",
  ],
}

/**
 * Secrets with a documented fallback.
 *
 * Reported so they are visible, but not a failure: `ANALYTICS_HASH_SECRET`
 * falls back to the service role key, which works but cannot be rotated on its
 * own.
 */
export const RECOMMENDED_SECRETS: Record<"app" | "consumer", string[]> = {
  app: ["ANALYTICS_HASH_SECRET", "SSLCOMMERZ_STORE_ID", "SSLCOMMERZ_STORE_PASSWORD"],
  consumer: [],
}

/** Vars the app reads at build time and at run time. */
const REQUIRED_VARS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SITE_URL",
]

/**
 * Strips `//` and block comments from JSONC.
 *
 * Written out rather than imported because it is a few lines and the alternative
 * is a dependency for one file. It respects strings, so a `"//"` inside a value
 * is left alone - which is the only way this can go wrong.
 */
export function parseJsonc(text: string): unknown {
  let output = ""
  let inString = false
  let inLineComment = false
  let inBlockComment = false

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    const next = text[index + 1]

    if (inLineComment) {
      if (character === "\n") {
        inLineComment = false
        output += character
      }

      continue
    }

    if (inBlockComment) {
      if (character === "*" && next === "/") {
        inBlockComment = false
        index += 1
      }

      continue
    }

    if (inString) {
      output += character

      if (character === "\\") {
        // Copy the escaped character so a `\"` does not end the string.
        output += next ?? ""
        index += 1
        continue
      }

      if (character === '"') {
        inString = false
      }

      continue
    }

    if (character === '"') {
      inString = true
      output += character
      continue
    }

    if (character === "/" && next === "/") {
      inLineComment = true
      index += 1
      continue
    }

    if (character === "/" && next === "*") {
      inBlockComment = true
      index += 1
      continue
    }

    output += character
  }

  return JSON.parse(output)
}

function isLocalUrl(value: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(value)
}

/** Everything wrong with the Worker configuration, whether or not it is fatal. */
export function checkWranglerConfig(config: WranglerConfig): ConfigIssue[] {
  const issues: ConfigIssue[] = []

  if (!config.name) {
    issues.push({ level: "error", message: "wrangler.jsonc has no `name`." })
  }

  // The self-reference is how the Worker calls itself for cache revalidation.
  // Cloudflare resolves a service binding by name, so a mismatch is a binding
  // that points at nothing.
  const self = (config.services ?? []).find(
    (service) => service.binding === "WORKER_SELF_REFERENCE"
  )

  if (!self) {
    issues.push({
      level: "error",
      message: "wrangler.jsonc has no WORKER_SELF_REFERENCE service binding.",
    })
  } else if (self.service !== config.name) {
    issues.push({
      level: "error",
      message: `WORKER_SELF_REFERENCE points at "${self.service}" but the Worker is named "${config.name}".`,
    })
  }

  // The incremental cache lives in one bucket; two bindings naming different
  // buckets means whichever OpenNext reaches is not the one the deploy created.
  const buckets = new Set(
    (config.r2_buckets ?? []).map((bucket) => bucket.bucket_name).filter(Boolean)
  )

  if (buckets.size > 1) {
    issues.push({
      level: "error",
      message: `wrangler.jsonc binds more than one R2 bucket: ${[...buckets].join(", ")}.`,
    })
  }

  for (const key of REQUIRED_VARS) {
    if (!config.vars?.[key]) {
      issues.push({ level: "error", message: `wrangler.jsonc is missing the var ${key}.` })
    }
  }

  const siteUrl = config.vars?.NEXT_PUBLIC_SITE_URL

  if (siteUrl && isLocalUrl(siteUrl)) {
    // The one that fails silently and everywhere: verification links, password
    // resets and payment return URLs are all built from this.
    issues.push({
      level: "error",
      message: `NEXT_PUBLIC_SITE_URL is ${siteUrl} - a deployment builds auth and payment links from it.`,
    })
  }

  return issues
}

/**
 * Whether the app produces to a queue the consumer actually reads.
 *
 * Two Workers, two config files, one queue name typed in both. A mismatch is
 * silent and total: the outbox publishes into a queue nobody consumes, so no
 * order email and no conversion is ever delivered, and the app looks healthy
 * while it happens.
 */
export function checkQueueWiring(
  producer: WranglerConfig,
  consumer: WranglerConfig
): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  const produced = (producer.queues?.producers ?? []).map((entry) => entry.queue)
  const consumed = (consumer.queues?.consumers ?? []).map((entry) => entry.queue)

  if (produced.length === 0) {
    issues.push({ level: "error", message: "wrangler.jsonc declares no queue producer." })
  }

  if (consumed.length === 0) {
    issues.push({
      level: "error",
      message: "workers/events-consumer/wrangler.jsonc declares no queue consumer.",
    })
  }

  for (const queue of produced) {
    if (queue && !consumed.includes(queue)) {
      issues.push({
        level: "error",
        message: `the app publishes to "${queue}" but the consumer reads ${consumed.map((name) => `"${name}"`).join(", ") || "nothing"}.`,
      })
    }
  }

  // A queue with no dead-letter queue loses whatever repeatedly crashes it.
  const withoutDeadLetter = (consumer.queues?.consumers ?? []).filter(
    (entry) => !entry.dead_letter_queue
  )

  if (withoutDeadLetter.length > 0) {
    issues.push({
      level: "warn",
      message: "the consumer has no dead-letter queue, so a poison message is lost rather than visible.",
    })
  }

  return issues
}

/** Which required and recommended secrets are absent from the environment. */
export function checkEnv(
  target: "app" | "consumer",
  env: Record<string, string | undefined>
): ConfigIssue[] {
  const issues: ConfigIssue[] = []

  for (const key of REQUIRED_SECRETS[target]) {
    if (!env[key]?.trim()) {
      issues.push({ level: "error", message: `${key} is not set.` })
    }
  }

  for (const key of RECOMMENDED_SECRETS[target]) {
    if (!env[key]?.trim()) {
      issues.push({
        level: "warn",
        message: `${key} is not set - it has a fallback, but cannot be rotated on its own.`,
      })
    }
  }

  return issues
}
