import { EditorSkeleton } from "@/components/dashboard/dashboard-skeleton"

/** Loading state for the page editor. */
export default function EditorLoading() {
  return (
    <div className="animate-pulse">
      <EditorSkeleton />
    </div>
  )
}
