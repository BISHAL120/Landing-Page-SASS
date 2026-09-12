import { FormPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for the product form. */
export default function ProductLoading() {
  return (
    <div className="animate-pulse">
      <FormPageSkeleton fieldRows={6} maxWidth="max-w-3xl" />
    </div>
  )
}
