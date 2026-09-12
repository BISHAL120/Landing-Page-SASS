import { StoresListSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for the store list. */
export default function StoresLoading() {
  return (
    <div className="animate-pulse">
      <StoresListSkeleton />
    </div>
  )
}
