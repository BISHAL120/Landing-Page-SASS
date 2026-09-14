import type { NextRequest } from "next/server"

/**
 * Authentication for the internal endpoints (maintenance, health).
 *
 * A shared secret, not a session, because the caller is a scheduler and has no
 * user. The comparison is constant-time: a secret checked with `===` stops at
 * the first differing byte, so how long a rejection takes tells a caller how
 * much of the value they guessed correctly.
 *
 * Extracted so the maintenance sweep and the health check cannot drift into two
 * different definitions of "authorized".
 */
/**
 * A length-safe, branch-free comparison.
 *
 * Strictly it cannot be constant-time across *different lengths* — a shorter
 * guess is rejected by the length check — but that leaks only the secret's
 * length, not its content, which is the part worth guessing.
 */
export function constantTimeEquals(expected: string, presented: string): boolean {
  const a = new TextEncoder().encode(expected)
  const b = new TextEncoder().encode(presented)

  if (a.length !== b.length) {
    return false
  }

  // Compared byte by byte with no early exit. Written out rather than using the
  // Workers-specific `crypto.subtle.timingSafeEqual`, which the DOM type
  // definitions do not know about and which would not run on Node.
  let difference = 0

  for (let index = 0; index < a.length; index += 1) {
    difference |= a[index]! ^ b[index]!
  }

  return difference === 0
}

export function isAuthorizedInternalRequest(request: NextRequest): boolean {
  const secret = process.env.MAINTENANCE_SECRET

  // No secret configured means the endpoint is closed, not open. An
  // unauthenticated maintenance route would let anyone suspend subscriptions.
  if (!secret) {
    return false
  }

  const header = request.headers.get("authorization") ?? ""
  const presented = header.startsWith("Bearer ") ? header.slice(7) : ""

  return constantTimeEquals(secret, presented)
}
