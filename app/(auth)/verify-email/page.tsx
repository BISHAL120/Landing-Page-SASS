import { cookies } from "next/headers"

import VerifyEmail from "@/components/auth/verifyEmail/verify-email"
import { SIGNUP_EMAIL_COOKIE } from "@/lib/auth/cookies"
import { isAuthEmailConfigured } from "@/lib/auth/email"
import { getCurrentUser } from "@/lib/auth/session"

const Page = async () => {
  // The address comes from a short-lived cookie set at signup, not from the
  // query string: the query string left it in browser history, server logs and
  // Referer headers.
  const cookieStore = await cookies()
  const email = cookieStore.get(SIGNUP_EMAIL_COOKIE)?.value ?? null

  // A user who confirms in another tab (or whose project has auto-confirm on)
  // already holds a session; offering only "resend"/"back to sign in" would be
  // a dead end for them.
  const user = await getCurrentUser()

  return (
    <VerifyEmail
      email={email}
      isAuthenticated={user !== null}
      emailConfigured={isAuthEmailConfigured()}
    />
  )
}

export default Page
