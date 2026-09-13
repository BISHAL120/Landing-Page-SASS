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

  return (
    <AccountSecurity
      factors={mfa.factors}
      hasVerifiedFactor={mfa.hasVerifiedFactor}
      redirectTo={isSafeRelativePath(next) ? next : "/dashboard"}
    />
  )
}

export default Page
