import AccountSecurity from "@/components/auth/accountSecurity/account-security"
import { isSafeRelativePath } from "@/lib/auth/redirect"
import { getMfaState, requireUser } from "@/lib/auth/session"

/**
 * Where an operator enrolls a second factor.
 *
 * Deliberately outside `app/admin/**`: the admin guard redirects here when an
 * operator has no factor, and an in-admin route would run that guard again and
 * loop. `requireUser` is the right gate — an operator without a factor passes it
 * (there is nothing to step up to yet), while an account that already has one and
 * has not stepped up is sent to the challenge first.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) => {
  const { next } = await searchParams

  await requireUser("/account/security")

  const mfa = await getMfaState()
  const destination = isSafeRelativePath(next) ? next : "/dashboard"

  // The operator console sends anyone without a verified factor here, and
  // without a word about why, being redirected off /admin reads as the panel
  // being broken rather than as a step left to do.
  const notice = destination.startsWith("/admin")
    ? "The operator console needs a second factor. Add an authenticator below and you will be taken straight there."
    : null

  return (
    <AccountSecurity
      factors={mfa.factors}
      hasVerifiedFactor={mfa.hasVerifiedFactor}
      redirectTo={destination}
      notice={notice}
    />
  )
}

export default Page
