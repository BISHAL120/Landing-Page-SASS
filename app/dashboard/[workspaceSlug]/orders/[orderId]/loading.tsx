import { DetailPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for a single order. */
export default function OrderDetailLoading() {
  return (
    <div className="animate-pulse">
      <DetailPageSkeleton />
    </div>
  )
}
