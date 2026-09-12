import {
  DashboardShellSkeleton,
  WorkspacePageSkeleton,
} from "@/components/dashboard/dashboard-skeleton"

/**
 * Loading state for the dashboard.
 *
 * This boundary sits above the workspace layout, so it covers the case where the
 * shell itself has not resolved yet - a cold load of a dashboard URL. It stands
 * in for the header and the sidebar as well as the page, at the shell's own
 * geometry, so the sidebar arriving does not shove the content sideways.
 *
 * Movement *within* a workspace is covered by the boundary inside
 * `[workspaceSlug]`, where the shell is already on screen.
 */
export default function DashboardLoading() {
  return (
    <DashboardShellSkeleton>
      <WorkspacePageSkeleton />
    </DashboardShellSkeleton>
  )
}
