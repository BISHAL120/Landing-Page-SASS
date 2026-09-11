import { NextResponse, type NextRequest } from "next/server"

import { resolveRedirectTarget } from "@/lib/auth/redirect"
import { createClient } from "@/lib/supabase/server"

/**
 * Landing point for the links we email out: signup confirmation and password
 * recovery.
 *
 * Supabase sends a PKCE `code` which is exchanged for a session here. The
 * exchange has to happen server-side because the code verifier lives in a
 * cookie.
 *
 * Workspace invitations do not use this route - they carry a custom token on
 * /accept-invitation instead.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get("code")
  const next = searchParams.get("next")
  const providerError = searchParams.get("error_description")

  if (providerError) {
    // The provider's description is not surfaced: it is raw external text and
    // the login page already has fixed copy for its known error codes. A fixed
    // code keeps the contract between this route and that page.
    return NextResponse.redirect(`${origin}/login?error=email_link_failed`)
  }

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=missing_code`)
  }

  const supabase = await createClient()
  const { error } = await supabase.auth.exchangeCodeForSession(code)

  if (error) {
    return NextResponse.redirect(`${origin}/login?error=link_expired`)
  }

  return NextResponse.redirect(
    `${origin}${resolveRedirectTarget(next, origin, "/onboarding")}`
  )
}
