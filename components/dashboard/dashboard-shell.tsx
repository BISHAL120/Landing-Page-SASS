"use client"

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { SidebarLeft01Icon } from "@hugeicons/core-free-icons"

import { DashboardSidebar } from "@/components/dashboard/dashboard-sidebar"
import { cn } from "@/lib/utils"
import type { WorkspaceRole } from "@/lib/permissions"
import {
  SIDEBAR_COLLAPSED,
  SIDEBAR_COOKIE,
  SIDEBAR_COOKIE_MAX_AGE,
  SIDEBAR_EXPANDED,
} from "@/lib/dashboard/sidebar"

/**
 * The dashboard's sidebar, and the control that hides it.
 *
 * The collapsed state lives here rather than in the layout because the button
 * that changes it sits in the header and the element it hides sits in the body —
 * two separate trees under one provider.
 *
 * The initial value comes from the server, which reads the cookie, so the first
 * paint is already correct. The cookie is written on toggle for the *next*
 * render; the current one updates from state, so the sidebar never waits for a
 * round trip to disappear.
 */

type SidebarState = {
  collapsed: boolean
  toggle: () => void
}

const SidebarContext = createContext<SidebarState | null>(null)

function useSidebar(): SidebarState {
  const state = useContext(SidebarContext)

  if (!state) {
    throw new Error(
      "Sidebar components must be rendered inside SidebarProvider"
    )
  }

  return state
}

export function SidebarProvider({
  defaultCollapsed,
  children,
}: {
  defaultCollapsed: boolean
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)

  const toggle = useCallback(() => {
    const next = !collapsed

    setCollapsed(next)

    // Written for the next page load. The server reads it while rendering the
    // shell, which is what stops the sidebar flashing open on navigation.
    document.cookie = `${SIDEBAR_COOKIE}=${
      next ? SIDEBAR_COLLAPSED : SIDEBAR_EXPANDED
    }; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}; samesite=lax`
  }, [collapsed])

  const value = useMemo(() => ({ collapsed, toggle }), [collapsed, toggle])

  return (
    <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>
  )
}

/** The header button that shows and hides the sidebar. */
export function SidebarToggle({ className }: { className?: string }) {
  const { collapsed, toggle } = useSidebar()

  return (
    <button
      type="button"
      onClick={toggle}
      aria-expanded={!collapsed}
      aria-label={collapsed ? "Show sidebar" : "Hide sidebar"}
      title={collapsed ? "Show sidebar" : "Hide sidebar"}
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-white/5 hover:text-white focus-visible:ring-3 focus-visible:ring-[#FF5C00]/25 focus-visible:outline-none",
        className
      )}
    >
      <HugeiconsIcon icon={SidebarLeft01Icon} className="size-4" />
    </button>
  )
}

/**
 * The body row: the sidebar and the page.
 *
 * The container widens when the sidebar is hidden so the space it gives up is
 * actually available to the page. Without that, collapsing would only help on
 * screens narrower than the maximum width.
 */
export function DashboardBody({
  workspaceSlug,
  workspaceName,
  roleLabel,
  role,
  features,
  planName,
  canUpgrade,
  lowStockCount,
  children,
}: {
  workspaceSlug: string
  workspaceName: string
  roleLabel: string
  role: WorkspaceRole
  features: Record<string, boolean>
  planName: string | null
  canUpgrade: boolean
  lowStockCount: number
  children: ReactNode
}) {
  const { collapsed } = useSidebar()

  return (
    <div
      className={cn(
        "mx-auto flex flex-col gap-8 px-5 py-8 lg:flex-row lg:px-8",
        collapsed ? "max-w-[1920px]" : "max-w-[1400px]"
      )}
    >
      {!collapsed && (
        <aside className="lg:w-56 lg:shrink-0">
          <div className="mb-6 min-w-0">
            <p className="truncate text-sm font-semibold text-white">
              {workspaceName}
            </p>
            <p className="mt-0.5 truncate text-xs text-white/40">{roleLabel}</p>
          </div>

          <DashboardSidebar
            workspaceSlug={workspaceSlug}
            role={role}
            features={features}
            planName={planName}
            canUpgrade={canUpgrade}
            lowStockCount={lowStockCount}
          />
        </aside>
      )}

      <main className="min-w-0 flex-1">{children}</main>
    </div>
  )
}
