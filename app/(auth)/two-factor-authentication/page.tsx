import TwoFactorAuthentication from "@/components/auth/twoFactorAuthentication/two-factor-authentication"
import { isSafeRelativePath } from "@/lib/auth/redirect"

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) => {
  const { next } = await searchParams

  return (
    <TwoFactorAuthentication
      redirectTo={isSafeRelativePath(next) ? next : "/onboarding"}
    />
  )
}

export default Page
