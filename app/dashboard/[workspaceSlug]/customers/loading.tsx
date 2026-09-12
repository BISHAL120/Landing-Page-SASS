import { ListPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for the customer list. */
export default function CustomersLoading() {
  return (
    <div className="animate-pulse">
      <ListPageSkeleton rows={6} showControls={false} />
    </div>
  )
}
