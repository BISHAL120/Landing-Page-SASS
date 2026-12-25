/**
 * Login attempt throttling.
 *
 * The evaluation is a pure function over attempt records so the lockout maths
 * can be tested without a database or clock. Database access is injected as a
 * `listAttempts` function; the service supplies the pg-backed list.
 *
 * Two independent windows are evaluated:
 * - per email: failures since the last successful login for that email, within
 *   the window, so a legitimate sign-in clears the account's failure streak
 *   rather than leaving the owner locked out after a typo;
 * - per IP: all failures from that address within the window, across emails,
 *   so checking many spellings of an address from one source still trips.
 *
 * Once a scope reaches its failure limit, lockout grows exponentially from the
 * most recent failure (base, 2x, 4x, ... capped at max). When the lockout period
 * has passed the attempt is allowed again; another failure raises the next
 * lockout one step.
 */

export type LoginAttemptRecord = {
  emailLower: string
  ip: string | null
  success: boolean
  createdAt: Date
}

export type RateLimitPolicy = {
  windowMs: number
  emailFailureLimit: number
  ipFailureLimit: number
  baseLockoutMs: number
  maxLockoutMs: number
}

export const DEFAULT_LOGIN_RATE_LIMIT: RateLimitPolicy = {
  windowMs: 15 * 60 * 1000,
  emailFailureLimit: 5,
  ipFailureLimit: 20,
  baseLockoutMs: 60 * 1000,
  maxLockoutMs: 15 * 60 * 1000,
}

export type RateLimitScope = "email" | "ip" | null

export type RateLimitDecision = {
  allowed: boolean
  retryAfterMs: number
  scope: RateLimitScope
  emailFailures: number
  ipFailures: number
  lockedUntil: Date | null
}

export type RateLimitInput = {
  emailLower: string
  ip: string | null
  now?: Date
  policy?: Partial<RateLimitPolicy>
}

type ScopeLock = {
  locked: boolean
  retryAfterMs: number
  lockedUntil: Date | null
}

function evaluateScopeLock(
  failures: LoginAttemptRecord[],
  failureLimit: number,
  policy: RateLimitPolicy,
  nowMs: number
): ScopeLock {
  if (failures.length < failureLimit) {
    return { locked: false, retryAfterMs: 0, lockedUntil: null }
  }

  let latestFailureMs = failures[0].createdAt.getTime()

  for (const failure of failures) {
    const timestamp = failure.createdAt.getTime()

    if (timestamp > latestFailureMs) {
      latestFailureMs = timestamp
    }
  }

  // Cap the exponent so a very long failure list cannot overflow the duration
  // calculation into Infinity.
  const excess = failures.length - failureLimit
  const duration = Math.min(
    policy.baseLockoutMs * 2 ** Math.min(excess, 30),
    policy.maxLockoutMs
  )
  const lockedUntilMs = latestFailureMs + duration

  if (nowMs < lockedUntilMs) {
    return {
      locked: true,
      retryAfterMs: lockedUntilMs - nowMs,
      lockedUntil: new Date(lockedUntilMs),
    }
  }

  return { locked: false, retryAfterMs: 0, lockedUntil: null }
}

function resolvePolicy(overrides?: Partial<RateLimitPolicy>): RateLimitPolicy {
  return { ...DEFAULT_LOGIN_RATE_LIMIT, ...overrides }
}

/**
 * Pure evaluation over a list of attempt records.
 */
export function evaluateLoginRateLimit(
  attempts: LoginAttemptRecord[],
  input: RateLimitInput
): RateLimitDecision {
  const now = input.now ?? new Date()
  const nowMs = now.getTime()
  const policy = resolvePolicy(input.policy)
  const windowStartMs = nowMs - policy.windowMs
  const ip = input.ip ?? null

  const inWindow = attempts.filter((attempt) => {
    const timestamp = attempt.createdAt.getTime()
    return timestamp >= windowStartMs && timestamp <= nowMs
  })

  const emailAttempts = inWindow.filter(
    (attempt) => attempt.emailLower === input.emailLower
  )

  let lastEmailSuccessMs: number | null = null

  for (const attempt of emailAttempts) {
    if (!attempt.success) {
      continue
    }

    const timestamp = attempt.createdAt.getTime()

    if (lastEmailSuccessMs === null || timestamp > lastEmailSuccessMs) {
      lastEmailSuccessMs = timestamp
    }
  }

  const emailFailures = emailAttempts.filter((attempt) => {
    if (attempt.success) {
      return false
    }

    return (
      lastEmailSuccessMs === null ||
      attempt.createdAt.getTime() > lastEmailSuccessMs
    )
  })

  const ipFailures = ip
    ? inWindow.filter((attempt) => !attempt.success && attempt.ip === ip)
    : []

  const emailLock = evaluateScopeLock(
    emailFailures,
    policy.emailFailureLimit,
    policy,
    nowMs
  )
  const ipLock = evaluateScopeLock(
    ipFailures,
    policy.ipFailureLimit,
    policy,
    nowMs
  )

  if (!emailLock.locked && !ipLock.locked) {
    return {
      allowed: true,
      retryAfterMs: 0,
      scope: null,
      emailFailures: emailFailures.length,
      ipFailures: ipFailures.length,
      lockedUntil: null,
    }
  }

  // If both scopes are locked, report whichever has the longer wait so the
  // caller is not told to retry while the other lock would still refuse.
  const emailWins =
    emailLock.locked && (!ipLock.locked || emailLock.retryAfterMs >= ipLock.retryAfterMs)
  const chosen = emailWins ? emailLock : ipLock

  return {
    allowed: false,
    retryAfterMs: chosen.retryAfterMs,
    scope: emailWins ? "email" : "ip",
    emailFailures: emailFailures.length,
    ipFailures: ipFailures.length,
    lockedUntil: chosen.lockedUntil,
  }
}

export type ListLoginAttemptsQuery = {
  emailLower: string
  ip: string | null
  since: Date
}

export type ListLoginAttempts = (
  query: ListLoginAttemptsQuery
) => Promise<LoginAttemptRecord[]>

/** Fetches the relevant attempt window through the injected query function. */
export async function enforceLoginRateLimit(
  listAttempts: ListLoginAttempts,
  input: RateLimitInput
): Promise<RateLimitDecision> {
  const now = input.now ?? new Date()
  const policy = resolvePolicy(input.policy)
  const since = new Date(now.getTime() - policy.windowMs)
  const attempts = await listAttempts({
    emailLower: input.emailLower,
    ip: input.ip ?? null,
    since,
  })

  return evaluateLoginRateLimit(attempts, {
    ...input,
    now,
    policy,
  })
}
