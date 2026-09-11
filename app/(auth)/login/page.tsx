import SignIn from "@/components/auth/login/login"
import { isSafeRelativePath } from "@/lib/auth/redirect"

/**
 * Codes produced by /auth/callback so the user is told why a link failed
 * instead of silently landing on an unexplained sign-in page.
 */
const ERROR_MESSAGES: Record<string, string> = {
  missing_code: "That link is incomplete. Request a new one and try again.",
  link_expired:
    "That link has expired or has already been used. Request a new one.",
  email_link_failed:
    "That link could not be used. Request a new one and try again.",
}

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>
}) => {
  const { error, next } = await searchParams

  // searchParams are already decoded, so a second decodeURIComponent() throws
  // a URIError on input like `%25` and turns the page into a 500.
  const initialError = error ? (ERROR_MESSAGES[error] ?? error) : null

  return (
    <SignIn
      initialError={initialError}
      redirectTo={isSafeRelativePath(next) ? next : "/onboarding"}
    />
  )
}

export default Page
