import { FormPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for store creation. */
export default function NewStoreLoading() {
  return (
    <div className="animate-pulse">
      <FormPageSkeleton fieldRows={4} maxWidth="max-w-lg" />
    </div>
  )
}
