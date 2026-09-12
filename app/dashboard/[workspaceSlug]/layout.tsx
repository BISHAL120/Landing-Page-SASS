import Link from "next/link"
import { cookies } from "next/headers"

import {
  DashboardBody,
  SidebarProvider,
  SidebarToggle,
} from "@/components/dashboard/dashboard-shell"
import { Button } from "@/components/ui/button"
import { signOut } from "@/lib/auth/actions"
import {
  SIDEBAR_COLLAPSED,
  SIDEBAR_COOKIE,
  SIDEBAR_FEATURE_KEYS,
} from "@/lib/dashboard/sidebar"
import { canUseFeature } from "@/lib/entitlements/service"
import { ROLE_LABELS } from "@/lib/permissions"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getPlanSummary } from "@/lib/workspaces/queries"

/**
 * Workspace shell.
 *
 * Authorization happens here rather than in each page: every route below this
 * layout inherits a verified membership, so a page cannot forget to check.
 *
 * The collapse preference is read here, on the server, so the first paint is
 * already correct. `SidebarProvider` keeps it in sync afterwards.
 */
const DashboardLayout = async ({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { user, membership, workspace } =
    await requireWorkspaceBySlug(workspaceSlug)

  const cookieStore = await cookies()
  const defaultCollapsed =
    cookieStore.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED

  // Resolved here, once, for the whole shell: the sidebar needs to know which
  // sections the plan includes on every page, and asking per navigation item
  // would be a query each.
  const [plan, ...featureFlags] = await Promise.all([
    getPlanSummary(workspace.id),
    ...SIDEBAR_FEATURE_KEYS.map((key) => canUseFeature(workspace.id, key)),
  ])

  const features = Object.fromEntries(
    SIDEBAR_FEATURE_KEYS.map((key, index) => [key, featureFlags[index] === true])
  )

  return (
    <SidebarProvider defaultCollapsed={defaultCollapsed}>
      <div className="min-h-svh bg-[#0a0a0a] text-white">
        {/* Sticky so the sidebar toggle stays reachable while the page scrolls.
            Its height is a variable so anything that needs to clear it can
            subtract --dashboard-header rather than repeating the number. */}
        <header className="sticky top-0 z-40 h-[var(--dashboard-header)] border-b border-white/10 bg-[#0a0a0a]/90 backdrop-blur">
          <div className="flex h-full items-center justify-between px-5 lg:px-8">
            <div className="flex min-w-0 items-center gap-2">
              <SidebarToggle />

              <Link
                href="/"
                className="font-heading text-sm font-semibold tracking-tight text-white/80 transition-colors hover:text-white"
              >
                LaunchLayer
              </Link>
            </div>

            <div className="flex items-center gap-3">
              {plan && (
                <span className="hidden rounded-md border border-[#FF5C00]/40 bg-[#FF5C00]/10 px-2 py-0.5 text-xs font-medium text-[#FF5C00] sm:inline">
                  {plan.planName}
                </span>
              )}
              <span className="hidden text-xs text-white/40 md:inline">
                {user.email}
              </span>
              <form action={signOut}>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/70 hover:bg-white/5 hover:text-white"
                >
                  Sign out
                </Button>
              </form>
            </div>
          </div>
        </header>

        <DashboardBody
          workspaceSlug={workspaceSlug}
          workspaceName={workspace.name}
          roleLabel={ROLE_LABELS[membership.role]}
          role={membership.role}
          features={features}
          planName={plan?.planName ?? null}
          canUpgrade={plan?.planKey !== "PREMIUM"}
        >
          {children}
        </DashboardBody>
      </div>
    </SidebarProvider>
  )
}

export default DashboardLayout
