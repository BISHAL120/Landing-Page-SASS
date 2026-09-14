import SignUp from "@/components/auth/signUp/sign-up"
import { isSafeRelativePath } from "@/lib/auth/redirect"
import { listPublicPlans } from "@/lib/plans/public"
import { formatPrice } from "@/lib/stores/schema"

/** The shape the workspace form accepts, so an unknown value is ignored. */
const PLAN_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,39}$/

/**
 * Sign-up, with the plan a visitor chose on the pricing page carried through it.
 *
 * The choice has to survive email verification, and `next` is the mechanism that
 * already does that: it rides the confirmation link and comes back out at
 * /auth/callback. So the plan is folded into the destination rather than stored
 * in a cookie, and the account is created without a plan at all — the plan is
 * applied when the workspace is created, one screen later, where it can still be
 * changed against the catalogue as it is at that moment.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; plan?: string; interval?: string }>
}) => {
  const { next, plan, interval } = await searchParams

  const requestedPlan =
    typeof plan === "string" && PLAN_KEY_PATTERN.test(plan) ? plan : null
  const billingInterval = interval === "YEARLY" ? "YEARLY" : "MONTHLY"

  const chosen = requestedPlan
    ? ((await listPublicPlans()).find((entry) => entry.key === requestedPlan) ?? null)
    : null

  // An explicit `next` wins: it belongs to whatever sent them here (an
  // invitation, a deep link), and the plan is only a preference.
  const destination = isSafeRelativePath(next)
    ? next
    : chosen
      ? `/onboarding?plan=${chosen.key}&interval=${billingInterval}`
      : undefined

  const yearly = billingInterval === "YEARLY" && chosen?.yearlyMinor !== null
  const amountMinor = chosen ? (yearly ? chosen.yearlyMinor! : chosen.monthlyMinor) : 0

  return (
    <SignUp
      redirectTo={destination}
      chosenPlan={
        chosen
          ? {
              name: chosen.name,
              price: formatPrice(amountMinor, chosen.currency).replace(/\.00$/, ""),
              periodLabel: amountMinor === 0 ? "" : yearly ? " / year" : " / month",
              paid: amountMinor > 0,
            }
          : null
      }
    />
  )
}

export default Page
