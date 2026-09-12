import { StoreDetailSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for a single store's detail page. */
export default function StoreDetailLoading() {
  return (
    <div className="animate-pulse">
      <StoreDetailSkeleton />
    </div>
  )
}
