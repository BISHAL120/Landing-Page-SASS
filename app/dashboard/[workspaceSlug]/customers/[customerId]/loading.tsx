import { DetailPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for a single customer. */
export default function CustomerDetailLoading() {
  return (
    <div className="animate-pulse">
      <DetailPageSkeleton />
    </div>
  )
}
