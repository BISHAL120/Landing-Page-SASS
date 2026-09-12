import { ListPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for the order list. */
export default function OrdersLoading() {
  return (
    <div className="animate-pulse">
      <ListPageSkeleton rows={6} showControls />
    </div>
  )
}
