import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"

import { supabaseConfig } from "@/lib/supabase/config"
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookies"
import type { Database } from "@/lib/supabase/types"

/**
 * Refreshes the Supabase auth token on every request and hands the updated
 * cookies to both the incoming request (so Server Components see them) and the
 * outgoing response (so the browser stores them).
 *
 * This only refreshes the session. Authorization is enforced in server code.
 */
export async function updateSession(
  request: NextRequest,
  /**
   * Headers to hand to the application when the caller has changed them.
   *
   * Passed to every response this function builds, including the replacement it
   * creates when the cookies change, so a modified header survives the refresh
   * rather than reappearing on the next request.
   */
  forwardHeaders?: Headers
) {
  const nextInit = forwardHeaders ? { headers: forwardHeaders } : undefined

  let supabaseResponse = nextInit
    ? NextResponse.next({ request: nextInit })
    : NextResponse.next({ request })

  // Undefined means the visitor has not signed in on this device, in which
  // case there is nothing to remember.
  const rememberMe = request.cookies.get(REMEMBER_ME_COOKIE)?.value

  const supabase = createServerClient<Database>(
    supabaseConfig.url,
    supabaseConfig.publishableKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value)
          }

          supabaseResponse = nextInit
            ? NextResponse.next({ request: nextInit })
            : NextResponse.next({ request })

          for (const { name, value, options } of cookiesToSet) {
            // Supabase pins auth cookies to 400 days. When the user declined
            // "remember me", drop the expiry so they are session cookies that
            // go away when the browser closes.
            const cookieOptions =
              rememberMe === "0"
                ? { ...options, maxAge: undefined, expires: undefined }
                : options

            supabaseResponse.cookies.set(name, value, cookieOptions)
          }
        },
      },
    }
  )

  // Do not insert code between createServerClient and getClaims() - it must
  // run on every request or the session can expire without being refreshed.
  //
  // getClaims() verifies the JWT signature against the project's public keys.
  // getSession() only decodes local storage and must never gate authorization.
  await supabase.auth.getClaims()

  // Only responses that carry a session must opt out of CDN caching. Setting
  // this unconditionally would drop the cache for the public marketing pages
  // and, later, the published storefronts.
  const carriesSession = request.cookies
    .getAll()
    .some((cookie) => cookie.name.startsWith("sb-"))

  if (carriesSession) {
    supabaseResponse.headers.set("Cache-Control", "private, no-store")
  }

  return supabaseResponse
}
