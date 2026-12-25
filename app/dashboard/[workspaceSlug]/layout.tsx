import Link from "next/link"
import { cookies } from "next/headers"

import { BrandLogo } from "@/components/brand"
import {
  DashboardBody,
  SidebarProvider,
  SidebarToggle,
} from "@/components/dashboard/dashboard-shell"
import { SubscriptionBlocked } from "@/components/dashboard/subscription-blocked"
import { WorkspaceSwitcher } from "@/components/dashboard/workspace-switcher"
import { Button } from "@/components/ui/button"
import { signOut } from "@/lib/auth/actions"
import {
  SIDEBAR_COLLAPSED,
  SIDEBAR_COOKIE,
  SIDEBAR_FEATURE_KEYS,
} from "@/lib/dashboard/sidebar"
import { getSubscriptionAccessBlocked } from "@/lib/billing/queries"
import { canUseFeature } from "@/lib/entitlements/service"
import { countLowStockAlerts } from "@/lib/orderops/queries"
import { hasPermission, ROLE_LABELS } from "@/lib/permissions"
import { listWorkspacesForUser, requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getPlanSummary, getWorkspaceAllowance } from "@/lib/workspaces/queries"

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
  //
  // The lapsed check rides along with them rather than in each page, so a page
  // cannot forget it - requirement 9.3 asks for a check on every protected
  // request, and this layout is the only place every protected request passes
  // through.
  const [plan, blocked, lowStockCount, ...featureFlags] = await Promise.all([
    getPlanSummary(workspace.id),
    getSubscriptionAccessBlocked(workspace.id),
    countLowStockAlerts(workspace.id),
    ...SIDEBAR_FEATURE_KEYS.map((key) => canUseFeature(workspace.id, key)),
  ])

  const features = Object.fromEntries(
    SIDEBAR_FEATURE_KEYS.map((key, index) => [key, featureFlags[index] === true])
  )

  // For the switcher: every workspace this account can open, and whether another
  // may still be created.
  const [workspaces, allowance] = await Promise.all([
    listWorkspacesForUser(user.id),
    getWorkspaceAllowance(),
  ])

  if (blocked.error) {
    // Failing open, deliberately: refusing every merchant their dashboard because
    // one query failed is a worse outage than a lapsed plan keeping access for
    // another hour.
    //
    // Logged because the alternative is silence. A missing function - a
    // migration written but never applied to this environment, say - looks
    // exactly like a healthy workspace from the outside, so the guard appears to
    // be working while not running at all.
    console.error(
      "[billing] could not read subscription state, allowing access:",
      blocked.error
    )
  }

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
                aria-label="Bikry home"
                className="hidden shrink-0 opacity-90 transition-opacity hover:opacity-100 sm:inline-flex"
              >
                <BrandLogo height={28} />
              </Link>

              <WorkspaceSwitcher
                workspaces={workspaces.map((workspace) => ({
                  slug: workspace.slug,
                  name: workspace.name,
                }))}
                currentSlug={workspaceSlug}
                canCreate={allowance.canCreate}
              />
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

        {blocked.data === true ? (
          // Rendered in place of the dashboard rather than redirected to. A
          // redirect would have to exempt its own destination to avoid a loop,
          // and this way the URL the merchant was on is still the one they are
          // on when access returns.
          <SubscriptionBlocked
            workspaceName={workspace.name}
            workspaceSlug={workspaceSlug}
            planName={plan?.planName ?? null}
            canManageBilling={hasPermission(membership.role, "billing.manage")}
          />
        ) : (
          <DashboardBody
            workspaceSlug={workspaceSlug}
            workspaceName={workspace.name}
            roleLabel={ROLE_LABELS[membership.role]}
            role={membership.role}
            features={features}
            planName={plan?.planName ?? null}
            canUpgrade={plan?.planKey !== "PREMIUM"}
            lowStockCount={lowStockCount}
          >
            {children}
          </DashboardBody>
        )}
      </div>
    </SidebarProvider>
  )
}

export default DashboardLayout
