"use server"

import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import type { AuthError, PostgrestError } from "@supabase/supabase-js"

import { hashInvitationToken } from "@/lib/auth/invitation-token"
import { isSafeRelativePath } from "@/lib/auth/redirect"
import {
  forgotPasswordSchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  verifyCodeSchema,
  verifyEnrollmentSchema,
} from "@/lib/auth/schema"
import { getMfaState } from "@/lib/auth/session"
import {
  REMEMBER_ME_COOKIE,
  SIGNUP_EMAIL_COOKIE,
} from "@/lib/supabase/cookies"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"

export type ActionResult<T = null> =
  { ok: true; data: T } | { ok: false; error: string }

export type SignInResult =
  { ok: true; requiresMfa: boolean } | { ok: false; error: string }

export type MfaEnrollment = {
  factorId: string
  qrCode: string
  secret: string
}

/**
 * Absolute origin used to build the links we email out.
 *
 * Supabase validates these against the project's redirect allow-list, so a
 * stale value here shows up as a rejected redirect rather than a broken link.
 */
function getSiteUrl() {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"
}

/**
 * Maps provider errors onto copy that is safe to show a user.
 *
 * Supabase messages are written for developers and sometimes distinguish
 * between cases we do not want to reveal, so nothing is passed through raw.
 */
function authErrorMessage(error: AuthError): string {
  switch (error.code) {
    case "invalid_credentials":
      return "Incorrect email or password."
    case "email_not_confirmed":
      return "Confirm your email address before signing in."
    case "user_already_exists":
    case "email_exists":
      return "An account with this email already exists."
    case "weak_password":
      return "That password is too weak. Use at least 8 characters."
    case "same_password":
      return "Your new password must be different from your current one."
    case "over_email_send_rate_limit":
      // This is a project-wide quota, not something the person in front of us
      // did. Telling them "too many attempts" would blame them for somebody
      // else's sends and would not explain why waiting a moment may not help.
      //
      // The built-in email provider allows 2 sends per hour for the entire
      // project, and that ceiling only lifts with custom SMTP configured.
      return "We could not send that email right now. Please try again in a few minutes, or contact support if it keeps failing."
    case "over_request_rate_limit":
      return "Too many attempts. Please wait a moment and try again."
    case "mfa_verification_failed":
    case "mfa_challenge_expired":
    case "mfa_factor_not_found":
      return "That code is not valid. Check your authenticator app and try again."
    case "insufficient_aal":
      // Supabase requires a fully stepped-up session before a password change
      // when the account has MFA. The reset page routes back through the 2FA
      // screen, so reaching this means the step was skipped or has expired.
      return "Verify your two-factor code before changing your password."
    default:
      return "Something went wrong. Please try again."
  }
}

function isRateLimited(error: AuthError | null): error is AuthError {
  return (
    error?.code === "over_email_send_rate_limit" ||
    error?.code === "over_request_rate_limit"
  )
}

export async function signIn(input: unknown): Promise<SignInResult> {
  const parsed = signInSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Check the highlighted fields and try again." }
  }

  const supabase = await createClient()

  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  })

  if (error) {
    return { ok: false, error: authErrorMessage(error) }
  }

  await setRememberMePreference(parsed.data.rememberMe)

  const { data: assurance } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel()

  // An account with a verified authenticator signs in at aal1 and has to step
  // up to aal2 before the session is fully privileged.
  const requiresMfa =
    assurance?.nextLevel === "aal2" &&
    assurance.currentLevel !== assurance.nextLevel

  return { ok: true, requiresMfa }
}

/**
 * Persists the "remember me" choice and applies it to the cookies sign-in just
 * wrote.
 */
async function setRememberMePreference(rememberMe: boolean) {
  const cookieStore = await cookies()

  cookieStore.set(REMEMBER_ME_COOKIE, rememberMe ? "1" : "0", {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // No maxAge: the preference itself should never outlive the browser.
  })

  if (!rememberMe) {
    await stripSessionCookiePersistence()
  }
}

/**
 * Rewrites the auth cookies in the jar as session cookies.
 *
 * Supabase's SSR helpers pin them to 400 days regardless of the options passed
 * to createServerClient, so "remember me = off" cannot be expressed through
 * cookie options. proxy.ts applies the same rule on every token refresh.
 *
 * This runs after any step that re-issues the cookies. Doing it only at sign-in
 * was not enough: the MFA step-up calls mfa.verify, which writes a fresh set
 * with the default expiry, so a user who declined "remember me" ended up with a
 * 400-day session after passing two-factor authentication.
 */
async function stripSessionCookiePersistence() {
  const cookieStore = await cookies()

  for (const cookie of cookieStore.getAll()) {
    if (!cookie.name.startsWith("sb-")) {
      continue
    }

    cookieStore.set(cookie.name, cookie.value, {
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      // The library's default has no Secure flag; keep it off in development
      // (cookies are served over http there) but on in production.
      secure: process.env.NODE_ENV === "production",
    })
  }
}

export async function signUp(
  input: unknown,
  redirectTo?: string
): Promise<ActionResult> {
  const parsed = signUpSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Check the highlighted fields and try again." }
  }

  // Signing up from an invitation has to preserve the invite: after the email
  // confirmation the callback hands this back, so the user lands back on the
  // accept-invitation screen instead of the generic onboarding route.
  const next = isSafeRelativePath(redirectTo) ? redirectTo : "/onboarding"

  const supabase = await createClient()

  const { error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      // Picked up by the handle_new_user() trigger to populate profiles.full_name.
      data: { full_name: parsed.data.fullName },
      emailRedirectTo: `${getSiteUrl()}/auth/callback?next=${encodeURIComponent(next)}`,
    },
  })

  // Deliberately uniform: an "email already registered" response is
  // indistinguishable from a successful signup, so this form cannot be used to
  // enumerate accounts. Only rate limiting is surfaced, because it says nothing
  // about whether the address exists.
  if (isRateLimited(error)) {
    return { ok: false, error: authErrorMessage(error) }
  }

  // Remember the address the confirmation was sent to, so /verify-email can
  // offer a resend button without putting it in the URL.
  const cookieStore = await cookies()

  cookieStore.set(SIGNUP_EMAIL_COOKIE, parsed.data.email, {
    path: "/verify-email",
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60,
  })

  return { ok: true, data: null }
}

export async function signOut(): Promise<void> {
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect("/login")
}

export async function resendVerificationEmail(
  input: unknown
): Promise<ActionResult> {
  const parsed = forgotPasswordSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Enter a valid email address." }
  }

  const supabase = await createClient()

  const { error } = await supabase.auth.resend({
    type: "signup",
    email: parsed.data.email,
    options: {
      emailRedirectTo: `${getSiteUrl()}/auth/callback?next=/onboarding`,
    },
  })

  // Confirming an address that is already verified is a user error, not a
  // failure of the request. Any other error is treated the same way signUp is:
  // surfacing it would tell an anonymous caller whether an address exists, so
  // only the project-wide rate limit is reported.
  if (isRateLimited(error)) {
    return { ok: false, error: authErrorMessage(error) }
  }

  return { ok: true, data: null }
}

export async function requestPasswordReset(
  input: unknown
): Promise<ActionResult> {
  const parsed = forgotPasswordSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Enter a valid email address." }
  }

  const supabase = await createClient()

  const { error } = await supabase.auth.resetPasswordForEmail(
    parsed.data.email,
    {
      redirectTo: `${getSiteUrl()}/auth/callback?next=/reset-password`,
    }
  )

  // Always report success unless the request was throttled. Anything else would
  // reveal whether the address belongs to an account.
  if (isRateLimited(error)) {
    return { ok: false, error: authErrorMessage(error) }
  }

  return { ok: true, data: null }
}

export async function updatePassword(input: unknown): Promise<ActionResult> {
  const parsed = resetPasswordSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Check the highlighted fields and try again." }
  }

  const supabase = await createClient()

  // Only a session established through a recovery link or a recent sign-in is
  // allowed to change the password. Supabase blocks the call unless the session
  // was created recently (auth.email.secure_password_change).
  const { data } = await supabase.auth.getClaims()

  if (!data?.claims) {
    return {
      ok: false,
      error: "Your reset link has expired. Request a new one.",
    }
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data.password,
  })

  if (error) {
    return { ok: false, error: authErrorMessage(error) }
  }

  return { ok: true, data: null }
}

export async function enrollMfa(): Promise<ActionResult<MfaEnrollment>> {
  if (await mfaManagementBlocked()) {
    return {
      ok: false,
      error: "Verify your two-factor code before managing authenticators.",
    }
  }

  const supabase = await createClient()

  // Abandoned enrollments accumulate and block re-enrollment, so clear any
  // factor that was created but never confirmed.
  const { data: existing } = await supabase.auth.mfa.listFactors()

  for (const factor of existing?.all ?? []) {
    if (factor.status === "unverified") {
      await supabase.auth.mfa.unenroll({ factorId: factor.id })
    }
  }

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}`,
  })

  if (error) {
    return { ok: false, error: authErrorMessage(error) }
  }

  if (!data?.totp) {
    return { ok: false, error: "Could not start authenticator setup." }
  }

  return {
    ok: true,
    data: {
      factorId: data.id,
      qrCode: data.totp.qr_code,
      secret: data.totp.secret,
    },
  }
}

/**
 * Five codes per account per fifteen minutes: generous for somebody
 * fat-fingering a code, useless for a script working through the six-digit
 * space.
 */
const MFA_ATTEMPT_LIMIT = 5
const MFA_ATTEMPT_WINDOW_SECONDS = 15 * 60

/**
 * Clears the MFA attempt budget after a successful verification.
 *
 * Through the service client because `clear_auth_attempts` is no longer granted
 * to `authenticated`: if the browser could clear its own budget, the cap above
 * would stop nothing.
 */
async function clearMfaAttempts(userId: string) {
  const service = createServiceClient()

  await service.rpc("clear_auth_attempts", { p_key: `mfa:${userId}` })
}

/**
 * True when this session may not manage authenticators yet.
 *
 * Adding, verifying or removing a factor is a credential change, so it needs a
 * fully stepped-up session. Without this an aal1 session (a password alone) could
 * enroll the attacker's own authenticator and reach aal2. GoTrue enforces the
 * same rule on hosted, but the boundary is the application's to hold rather than
 * the provider's — the local stack historically did not enforce it.
 */
async function mfaManagementBlocked(): Promise<boolean> {
  const mfa = await getMfaState()

  return mfa.hasVerifiedFactor && mfa.currentLevel !== "aal2"
}

export async function verifyMfa(input: unknown): Promise<ActionResult> {
  const parsed = verifyCodeSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Enter the 6-digit code." }
  }

  const supabase = await createClient()

  const { data: claims } = await supabase.auth.getClaims()
  const userId = claims?.claims?.sub

  if (!userId) {
    return { ok: false, error: "Your session has expired. Sign in again." }
  }

  // A six-digit code is only safe if the number of attempts is capped. The
  // counter lives in the database: an in-process limiter resets on deploy and is
  // not shared between instances.
  const { data: allowed, error: throttleError } = await supabase.rpc(
    "consume_auth_attempt",
    {
      p_key: `mfa:${userId}`,
      p_limit: MFA_ATTEMPT_LIMIT,
      p_window_seconds: MFA_ATTEMPT_WINDOW_SECONDS,
    }
  )

  if (throttleError) {
    // Fail closed: without the check there is no cap at all.
    return {
      ok: false,
      error: "Could not verify the code right now. Please try again.",
    }
  }

  if (!allowed) {
    return {
      ok: false,
      error: "Too many incorrect codes. Wait 15 minutes and try again.",
    }
  }

  const { data: factors, error: factorsError } =
    await supabase.auth.mfa.listFactors()

  if (factorsError) {
    return { ok: false, error: authErrorMessage(factorsError) }
  }

  // Only a confirmed factor may be challenged. Falling back to whatever factor
  // exists would let a session challenge an enrollment that was never verified.
  const factor = factors?.totp.find(
    (candidate) => candidate.status === "verified"
  )

  if (!factor) {
    return { ok: false, error: "No authenticator is set up on this account." }
  }

  const { data: challenge, error: challengeError } =
    await supabase.auth.mfa.challenge({ factorId: factor.id })

  if (challengeError) {
    return { ok: false, error: authErrorMessage(challengeError) }
  }

  const { error } = await supabase.auth.mfa.verify({
    factorId: factor.id,
    challengeId: challenge.id,
    code: parsed.data.code,
  })

  if (error) {
    return { ok: false, error: authErrorMessage(error) }
  }

  // A correct code clears the budget, so a later slip cannot lock somebody out
  // of their own account.
  await clearMfaAttempts(userId)

  // mfa.verify re-issues the auth cookies with the library's default expiry,
  // which would otherwise reinstate a persistent session after the user
  // explicitly declined "remember me" at sign-in.
  const cookieStore = await cookies()

  if (cookieStore.get(REMEMBER_ME_COOKIE)?.value === "0") {
    await stripSessionCookiePersistence()
  }

  return { ok: true, data: null }
}

/**
 * Completes a fresh authenticator enrollment.
 *
 * `verifyMfa` deliberately challenges only an already-verified factor, so it
 * cannot finish an enrollment — the factor it would need to challenge is still
 * `unverified`. This challenges the factor named by the caller instead, which is
 * what promotes it to verified. The factor must belong to the caller and the
 * same attempt budget applies, because a six-digit code is only safe if the
 * number of guesses is capped.
 */
export async function verifyEnrollment(input: unknown): Promise<ActionResult> {
  if (await mfaManagementBlocked()) {
    return {
      ok: false,
      error: "Verify your two-factor code before managing authenticators.",
    }
  }

  const parsed = verifyEnrollmentSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Enter the 6-digit code." }
  }

  const supabase = await createClient()

  const { data: claims } = await supabase.auth.getClaims()
  const userId = claims?.claims?.sub

  if (!userId) {
    return { ok: false, error: "Your session has expired. Sign in again." }
  }

  const { data: allowed, error: throttleError } = await supabase.rpc(
    "consume_auth_attempt",
    {
      p_key: `mfa:${userId}`,
      p_limit: MFA_ATTEMPT_LIMIT,
      p_window_seconds: MFA_ATTEMPT_WINDOW_SECONDS,
    }
  )

  if (throttleError) {
    // Fail closed: without the check there is no cap at all.
    return {
      ok: false,
      error: "Could not verify the code right now. Please try again.",
    }
  }

  if (!allowed) {
    return {
      ok: false,
      error: "Too many incorrect codes. Wait 15 minutes and try again.",
    }
  }

  const { data: factors, error: factorsError } =
    await supabase.auth.mfa.listFactors()

  if (factorsError) {
    return { ok: false, error: authErrorMessage(factorsError) }
  }

  // The id came from the browser, so it is checked against this account's own
  // factors rather than trusted.
  const factor = factors?.all.find(
    (candidate) => candidate.id === parsed.data.factorId
  )

  if (!factor) {
    return {
      ok: false,
      error: "That authenticator is no longer available. Start again.",
    }
  }

  const { data: challenge, error: challengeError } =
    await supabase.auth.mfa.challenge({ factorId: factor.id })

  if (challengeError) {
    return { ok: false, error: authErrorMessage(challengeError) }
  }

  const { error } = await supabase.auth.mfa.verify({
    factorId: factor.id,
    challengeId: challenge.id,
    code: parsed.data.code,
  })

  if (error) {
    return { ok: false, error: authErrorMessage(error) }
  }

  await clearMfaAttempts(userId)

  // Same cookie rule as the step-up path: verifying re-issues the auth cookies.
  const cookieStore = await cookies()

  if (cookieStore.get(REMEMBER_ME_COOKIE)?.value === "0") {
    await stripSessionCookiePersistence()
  }

  return { ok: true, data: null }
}

/**
 * Removes an authenticator.
 *
 * Supabase will not let the browser remove a factor it is not fully stepped up
 * for, so an aal1 session is refused server-side. Removing the last factor drops
 * the account back to a password-only sign-in — for a platform operator that
 * means the admin guard will route them straight back here to enroll again,
 * which is the intended posture rather than an accident.
 */
export async function removeMfaFactor(input: {
  factorId: string
}): Promise<ActionResult> {
  if (await mfaManagementBlocked()) {
    return {
      ok: false,
      error: "Verify your two-factor code before managing authenticators.",
    }
  }

  const factorId =
    typeof input?.factorId === "string" ? input.factorId.trim() : ""

  if (factorId.length === 0) {
    return { ok: false, error: "That authenticator is no longer available." }
  }

  const supabase = await createClient()

  const { data: claims } = await supabase.auth.getClaims()

  if (!claims?.claims?.sub) {
    return { ok: false, error: "Your session has expired. Sign in again." }
  }

  const { error } = await supabase.auth.mfa.unenroll({ factorId })

  if (error) {
    return { ok: false, error: authErrorMessage(error) }
  }

  return { ok: true, data: null }
}

/**
 * Maps the errors raised by the invitation functions onto user-facing copy.
 *
 * Those functions write their own messages for the invitee, but anything else
 * that can go wrong — a constraint, a permission check — would leak schema
 * detail if error.message were shown, so only known codes are translated.
 */
function invitationErrorMessage(error: PostgrestError): string {
  switch (error.code) {
    case "P0002":
      return "This invitation is invalid or has expired."
    case "42501":
      return "Sign in with the email address this invitation was sent to."
    default:
      return "Could not complete that request. Please try again."
  }
}

export async function acceptInvitation(
  token: string
): Promise<ActionResult<{ workspaceId: string }>> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("accept_invitation", {
    invitation_token_hash: hashInvitationToken(token),
  })

  if (error) {
    return { ok: false, error: invitationErrorMessage(error) }
  }

  return { ok: true, data: { workspaceId: data } }
}

export async function declineInvitation(token: string): Promise<ActionResult> {
  const supabase = await createClient()

  const { error } = await supabase.rpc("decline_invitation", {
    invitation_token_hash: hashInvitationToken(token),
  })

  if (error) {
    return { ok: false, error: invitationErrorMessage(error) }
  }

  return { ok: true, data: null }
}
