import { cache } from "react"
import { redirect } from "next/navigation"

import { isSafeRelativePath } from "@/lib/auth/redirect"
import { createClient } from "@/lib/supabase/server"

export type SessionUser = {
  id: string
  email: string | null
}

/**
 * The authenticated user for this request, or null.
 *
 * `cache` dedupes the lookup so a layout, a page and several components can all
 * ask for the user without repeating the JWT verification.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient()

  // getClaims() verifies the JWT signature against the project's public keys.
  // getSession() would only decode the cookie, which the client controls.
  const { data, error } = await supabase.auth.getClaims()

  if (error || !data?.claims) {
    return null
  }

  const { sub, email } = data.claims

  if (!sub) {
    return null
  }

  return {
    id: sub,
    email: typeof email === "string" ? email : null,
  }
})

/**
 * True when the session has not completed a required second factor.
 *
 * A password sign-in for an account with a verified authenticator produces an
 * aal1 session that is otherwise fully valid, so every protected entry point
 * has to check this - the 2FA screen is not a gate on its own.
 */
export const isMfaStepUpRequired = cache(async (): Promise<boolean> => {
  const supabase = await createClient()

  const { data, error } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel()

  if (error || !data) {
    // The assurance level could not be read, so fall back to the factor list
    // rather than assuming "not required": a transient read failure must not
    // let a refund or a plan change through at aal1. Failing closed outright
    // would send a factor-less user to a challenge they cannot pass (a dead
    // end), so the requirement stands only when the account actually has a
    // verified factor to use - and if even the list is unreadable, there is
    // nothing to require.
    const mfa = await getMfaState()

    console.warn(
      "[auth] could not read the MFA assurance level; falling back to the factor list:",
      error?.message ?? "no data"
    )

    return mfa.hasVerifiedFactor && mfa.currentLevel !== "aal2"
  }

  return data.nextLevel === "aal2" && data.currentLevel !== data.nextLevel
})

export type MfaFactor = {
  id: string
  name: string
  status: string
  createdAt: string
}

export type MfaState = {
  /** `aal1` or `aal2` for this session, or null if it could not be read. */
  currentLevel: string | null
  /** What the account could reach; `aal2` once a verified factor exists. */
  nextLevel: string | null
  hasVerifiedFactor: boolean
  factors: MfaFactor[]
}

/**
 * The account's second-factor state.
 *
 * Reads the assurance level *and* the factor list, because they answer different
 * questions: the level says whether this session has stepped up, the list says
 * whether the account can. An operator with no verified factor can never reach
 * aal2, so the guard needs both to tell "has not stepped up yet" from "has
 * nothing to step up with" — the first sends them to the challenge, the second
 * to enrollment.
 */
export const getMfaState = cache(async (): Promise<MfaState> => {
  const supabase = await createClient()

  const [{ data: assurance }, { data: factors }] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    supabase.auth.mfa.listFactors(),
  ])

  const all = factors?.all ?? []

  return {
    currentLevel: assurance?.currentLevel ?? null,
    nextLevel: assurance?.nextLevel ?? null,
    hasVerifiedFactor: all.some((factor) => factor.status === "verified"),
    factors: all.map((factor) => ({
      id: factor.id,
      name: factor.friendly_name ?? "Authenticator",
      status: factor.status,
      createdAt: factor.created_at,
    })),
  }
})

/**
 * True when an operator has suspended this account.
 *
 * Supabase Auth owns sign-in, so a suspended account can still authenticate — it
 * gets a perfectly valid session. The database predicates
 * (`is_workspace_member`, `is_platform_admin`) are what actually contain it; this
 * is how the application tells the person, instead of showing them a dashboard
 * that returns nothing.
 */
export const isProfileSuspended = cache(async (userId: string): Promise<boolean> => {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("profiles")
    .select("status")
    .eq("id", userId)
    .maybeSingle()

  if (error || !data) {
    // Fails open. A profile read that cannot be made is not evidence of a
    // suspension, and locking every merchant out over a transient error is the
    // worse failure; the database predicates still deny them data.
    return false
  }

  return data.status === "SUSPENDED"
})

/**
 * Requires a fully authenticated user, redirecting otherwise.
 *
 * Called from Server Components and Server Actions. Never rely on the proxy for
 * this - a matcher change can silently remove its coverage.
 */
export async function requireUser(next?: string): Promise<SessionUser> {
  const user = await getCurrentUser()

  if (!user) {
    // The destination is carried through sign-in as well as through the
    // second-factor challenge. Without it, somebody who follows a link to
    // /admin while signed out signs in and lands on onboarding, which reads as
    // the page they asked for not existing.
    redirect(
      next && isSafeRelativePath(next)
        ? `/login?next=${encodeURIComponent(next)}`
        : "/login"
    )
  }

  // Checked before the MFA step-up: a suspended account must not be able to
  // complete a second factor into a session it cannot use anyway.
  if (await isProfileSuspended(user.id)) {
    redirect("/account-suspended")
  }

  if (await isMfaStepUpRequired()) {
    // Carry the destination through the challenge, or the caller (an operator
    // opening /admin, say) lands on the 2FA page's default and never returns.
    redirect(
      next && isSafeRelativePath(next)
        ? `/two-factor-authentication?next=${encodeURIComponent(next)}`
        : "/two-factor-authentication"
    )
  }

  return user
}

/**
 * Why a request from a route handler was refused.
 *
 * `unauthenticated` and `mfa_required` are both refusals but they are not the
 * same answer: one is "sign in", the other is "finish signing in". A route that
 * collapsed them would tell a merchant with a second factor to do something they
 * have already done.
 */
export type ApiUserResult =
  | { ok: true; user: SessionUser }
  | { ok: false; reason: "unauthenticated" | "suspended" | "mfa_required" }

/**
 * The authenticated user for a route handler, or why there isn't one.
 *
 * The same checks `requireUser` makes, without the redirects: a JSON endpoint has
 * to answer 401 rather than send a `fetch` to an HTML sign-in page. It lives here,
 * beside the redirecting version, so the two cannot drift - an endpoint that only
 * verified the session was reachable at aal1 by an account that had a verified
 * second factor it had not used, which is exactly the gap the dashboard closes on
 * every page load.
 */
export const requireApiUser = cache(async (): Promise<ApiUserResult> => {
  const user = await getCurrentUser()

  if (!user) {
    return { ok: false, reason: "unauthenticated" }
  }

  if (await isProfileSuspended(user.id)) {
    return { ok: false, reason: "suspended" }
  }

  if (await isMfaStepUpRequired()) {
    return { ok: false, reason: "mfa_required" }
  }

  return { ok: true, user }
})
