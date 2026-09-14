import { redirect } from "next/navigation"

import CreateWorkspace from "@/components/onboarding/create-workspace"
import { requireUser } from "@/lib/auth/session"
import { listPublicPlans } from "@/lib/plans/public"
import { listWorkspacesForUser } from "@/lib/tenancy/router"
import { getWorkspaceAllowance } from "@/lib/workspaces/queries"

/** The same shape the workspace form accepts, so an unknown value is ignored. */
const PLAN_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,39}$/

/**
 * Onboarding entry point.
 *
 * A user with no workspace is asked to create one. A user who already has one
 * is sent to it, so a stale bookmark or a post-login redirect never drops them
 * into a second-workspace form by accident; `?new=1` is the deliberate path.
 *
 * `?plan=` arrives from the pricing page by way of sign-up and email
 * verification, and only preselects: the choice is confirmed on this screen,
 * against the catalogue as it is now rather than as it was when the visitor
 * clicked.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ new?: string; plan?: string; interval?: string }>
}) => {
  const user = await requireUser()
  const { new: forceNew, plan, interval } = await searchParams

  const [workspaces, allowance, plans] = await Promise.all([
    listWorkspacesForUser(user.id),
    getWorkspaceAllowance(),
    listPublicPlans(),
  ])

  if (workspaces.length > 0 && forceNew !== "1") {
    redirect(`/dashboard/${workspaces[0].slug}`)
  }

  // A key that is not in the catalogue is dropped rather than passed on: the
  // form would otherwise start with nothing selected and submit a plan the
  // database would refuse.
  const requestedPlan =
    plan && PLAN_KEY_PATTERN.test(plan) && plans.some((entry) => entry.key === plan)
      ? plan
      : null

  const initialPlanKey = requestedPlan ?? plans[0]?.key ?? "FREE"

  const initialPlan = plans.find((entry) => entry.key === initialPlanKey)

  // A yearly request is honoured only if the plan is actually sold that way.
  const initialInterval =
    interval === "YEARLY" && initialPlan?.yearlyMinor !== null ? "YEARLY" : "MONTHLY"

  return (
    <CreateWorkspace
      workspaceCount={workspaces.length}
      canCreate={allowance.canCreate}
      maxWorkspaces={allowance.maxWorkspaces}
      upgradeSlug={workspaces[0]?.slug ?? null}
      plans={plans}
      initialPlanKey={initialPlanKey}
      initialInterval={initialInterval}
    />
  )
}

export default Page
