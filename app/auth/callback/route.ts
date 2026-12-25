import { NextResponse, type NextRequest } from "next/server"

import { withServiceTransaction } from "@/lib/db/tenant"
import {
  normalizeClientIp,
  validateResetTokenAction,
  verifyEmailLinkAction,
} from "@/lib/auth/action-core"
import { RESET_TOKEN_COOKIE } from "@/lib/auth/cookies"
import { createPgMfaStore } from "@/lib/auth/mfa-store"
import { resolveRedirectTarget, resolveRequestOrigin } from "@/lib/auth/redirect"
import { createPgAuthStore } from "@/lib/auth/service"
import {
  sessionCookieOptions,
  sessionMaxAgeSeconds,
} from "@/lib/auth/sessions"

/**
 * Landing point for emailed verification and password-reset links.
 *
 * Links now carry our own opaque token and a purpose:
 *   /auth/callback?purpose=verify&token=...&next=/onboarding
 *   /auth/callback?purpose=reset&token=...
 *
 * Old Supabase links carried a PKCE `code` (or an error description). Those
 * are redirected to login with a fixed error code rather than throwing - an
 * emailed link from before the cutover must still land somewhere sensible.
 * Workspace invitations do not use this route; they carry their own token on
 * /accept-invitation.
 */

function secureCookies(): boolean {
  return process.env.NODE_ENV === "production"
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const origin = resolveRequestOrigin({
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
    forwardedHost: request.headers.get("x-forwarded-host"),
    forwardedProto: request.headers.get("x-forwarded-proto"),
    host: request.headers.get("host"),
    fallback: request.nextUrl.origin,
  })
  const purpose = searchParams.get("purpose")
  const token = searchParams.get("token")
  const next = searchParams.get("next")
  const legacyCode = searchParams.get("code")
  const providerError =
    searchParams.get("error_description") ?? searchParams.get("error")

  if (providerError) {
    return NextResponse.redirect(`${origin}/login?error=email_link_failed`)
  }

  if (!token) {
    return NextResponse.redirect(
      `${origin}/login?error=${legacyCode ? "link_expired" : "missing_code"}`
    )
  }

  if (purpose === "reset") {
    const validated = await withServiceTransaction((client) =>
      validateResetTokenAction(
        {
          store: {
            ...createPgAuthStore(client),
            ...createPgMfaStore(client),
          },
        },
        token
      )
    )

    if (!validated.ok) {
      return NextResponse.redirect(`${origin}/login?error=link_expired`)
    }

    const response = NextResponse.redirect(`${origin}/reset-password`)
    const maxAge = sessionMaxAgeSeconds(validated.expiresAt)

    response.cookies.set(RESET_TOKEN_COOKIE, token, {
      httpOnly: true,
      secure: secureCookies(),
      sameSite: "lax",
      path: "/",
      maxAge,
    })
    response.headers.set("Cache-Control", "private, no-store")
    return response
  }

  if (purpose === "verify") {
    const ip = normalizeClientIp(
      request.headers.get("x-forwarded-for") ??
        request.headers.get("cf-connecting-ip")
    )
    const userAgent = request.headers.get("user-agent")
    const verified = await withServiceTransaction((client) =>
      verifyEmailLinkAction(
        {
          store: {
            ...createPgAuthStore(client),
            ...createPgMfaStore(client),
          },
        },
        { token, ip, userAgent }
      )
    )

    if (!verified.ok) {
      return NextResponse.redirect(`${origin}/login?error=link_expired`)
    }

    const target = resolveRedirectTarget(next, origin, "/onboarding")
    const destination = verified.requiresTotp
      ? `/two-factor-authentication?next=${encodeURIComponent(target)}`
      : target
    const response = NextResponse.redirect(`${origin}${destination}`)
    const options = sessionCookieOptions({
      maxAgeSeconds: sessionMaxAgeSeconds(verified.session.expiresAt),
      secure: secureCookies(),
    })

    response.cookies.set({
      name: options.name,
      value: verified.token,
      httpOnly: options.httpOnly,
      secure: options.secure,
      sameSite: options.sameSite,
      path: options.path,
      maxAge: options.maxAge,
    })
    response.headers.set("Cache-Control", "private, no-store")
    return response
  }

  // Unknown purpose or an old link shape: land on login with a fixed code.
  return NextResponse.redirect(`${origin}/login?error=link_expired`)
}
