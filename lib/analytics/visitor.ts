/**
 * The visitor key: a daily-rotating, keyed hash.
 *
 * It exists so traffic can be counted without storing anything that identifies
 * anyone. The address and the user agent never leave this function, the day is
 * part of the input so yesterday's key cannot be derived from today's, and the
 * secret means the output cannot be brute-forced back to an address by anyone
 * who does read the table - which is the failure mode of hashing an IP with no
 * key at all, since there are only a few billion addresses to try.
 *
 * The key is scoped to the day, so "unique visitors" is a per-day figure. Sum
 * daily uniques over a month and a returning visitor is counted once per day;
 * that is the deliberate cost of not being able to follow anybody across days.
 */

const DAY_MS = 24 * 60 * 60 * 1000

function hashSecret(): string | null {
  // A dedicated secret is preferred, but the service role key is always present
  // on the server and is already secret, so an unconfigured deployment degrades
  // to a keyed hash rather than to an unkeyed one.
  return process.env.ANALYTICS_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || null
}

/** The UTC day number, which is what makes the key rotate. */
function dayNumber(at: Date): number {
  return Math.floor(at.getTime() / DAY_MS)
}

export async function visitorKeyFor({
  address,
  userAgent,
  at = new Date(),
}: {
  address: string
  userAgent: string
  at?: Date
}): Promise<string | null> {
  const secret = hashSecret()

  if (!secret) {
    return null
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )

  const message = `${dayNumber(at)}|${address}|${userAgent}`
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message)
  )

  // Half the digest is plenty to count distinct visitors within a day and keeps
  // the stored value comfortably inside the column's 64-character bound.
  return Array.from(new Uint8Array(signature))
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}
