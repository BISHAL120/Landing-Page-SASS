import { FormPageSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for the plan editor. */
export default function PlanEditorLoading() {
  return (
    <div className="animate-pulse">
      <FormPageSkeleton fieldRows={6} maxWidth="max-w-3xl" />
    </div>
  )
}
