import { redirect } from "next/navigation"

import ResetPassword from "@/components/auth/resetPassword/reset-password"
import { getCurrentUser, isMfaStepUpRequired } from "@/lib/auth/session"

const Page = async () => {
  // A recovery link signs the user in at aal1. Supabase refuses a password
  // change from that session when the account has MFA enabled, so complete the
  // second factor first and come back here.
  const user = await getCurrentUser()

  if (user && (await isMfaStepUpRequired())) {
    redirect("/two-factor-authentication?next=/reset-password")
  }

  return <ResetPassword />
}

export default Page
