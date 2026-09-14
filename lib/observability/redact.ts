/**
 * Redaction for anything that reaches a log line.
 *
 * Requirement 26: connection strings, webhook secrets, tokens, payment payloads
 * and customer data must not be logged. A logger that relies on every call site
 * remembering that is a logger that eventually leaks one, so the filtering is
 * here, keyed on the field name, and applies to the whole object tree.
 *
 * Over-redacting is the deliberate failure direction: a redacted field costs a
 * debugging round trip, a leaked token costs an ad account.
 */

/**
 * Field names whose values never go to a log.
 *
 * `payload` is included because the outbox and provider payloads carry order and
 * customer data, and a log line is not a safe place for either.
 */
const SENSITIVE_KEY =
  /(secret|token|password|passwd|authorization|cookie|api[_-]?key|signature|payload|card|cvv|ssn|connection[_-]?string)/i

/** A log line has to stay small enough to be useful; the rest is truncated. */
const MAX_STRING = 500
const MAX_ARRAY = 50
const MAX_DEPTH = 6

export const REDACTED = "[redacted]"

/** A copy of a value with sensitive fields replaced and long strings cut. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    return "[truncated]"
  }

  if (value === null || value === undefined) {
    return value
  }

  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value
  }

  if (value instanceof Date) {
    return value.toISOString()
  }

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((entry) => redact(entry, depth + 1))
  }

  if (typeof value === "object") {
    const out: Record<string, unknown> = {}

    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(entry, depth + 1)
    }

    return out
  }

  // Functions and symbols have no useful serialisation.
  return String(value)
}

/**
 * Credential-shaped substrings inside a free-text message.
 *
 * Key-name redaction cannot help here: an error message is one opaque string,
 * often built by a provider from the request it refused, so a token can appear
 * inside it with no field name to filter on. These patterns strip the common
 * shapes - a query parameter, a bearer token, and the userinfo of a connection
 * string.
 */
const SECRET_PATTERNS: [RegExp, string][] = [
  [
    /\b(access[_-]?token|refresh[_-]?token|token|api[_-]?key|apikey|secret|password|signature)=([^&\s"']+)/gi,
    "$1=[redacted]",
  ],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [redacted]"],
  [/(\/\/)[^/@\s]+(:[^/@\s]*)?@/g, "$1[redacted]@"],
]

/** An error's message, redacted and bounded, safe to log. */
export function safeErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown error"

  const redacted = SECRET_PATTERNS.reduce(
    (message, [pattern, replacement]) => message.replace(pattern, replacement),
    raw
  )

  return redacted.length > MAX_STRING ? `${redacted.slice(0, MAX_STRING)}…` : redacted
}
