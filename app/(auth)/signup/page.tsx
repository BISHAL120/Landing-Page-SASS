import SignUp from "@/components/auth/signUp/sign-up"
import { isSafeRelativePath } from "@/lib/auth/redirect"

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) => {
  const { next } = await searchParams

  return <SignUp redirectTo={isSafeRelativePath(next) ? next : undefined} />
}

export default Page
