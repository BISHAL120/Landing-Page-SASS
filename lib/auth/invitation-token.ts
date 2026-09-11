import { createHash } from "node:crypto"

/**
 * Hashes an invitation token for storage and lookup.
 *
 * Only the hash is ever written to the database, so a leaked table cannot be
 * replayed against the invitation links that were emailed out.
 */
export function hashInvitationToken(token: string) {
  return createHash("sha256").update(token).digest("hex")
}
