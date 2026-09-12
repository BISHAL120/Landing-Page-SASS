import { WorkspacePageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/**
 * Loading state for the workspace overview.
 *
 * Sits below the workspace layout, so the header and sidebar stay on screen and
 * only the page content is replaced. It mirrors the overview's real structure -
 * the store cards, the activity row, the usage meters - so nothing moves when
 * the data arrives.
 *
 * The other dashboard routes each have their own boundary beside this one; a
 * shared skeleton here would be standing in for pages it does not resemble.
 */
export default function WorkspaceOverviewLoading() {
  return (
    <div className="animate-pulse">
      <WorkspacePageSkeleton />
    </div>
  )
}
