/**
 * Loading state for the dashboard.
 *
 * Rendered while a workspace's data is being read. It matches the shell's
 * background so navigating between dashboard pages does not flash white.
 */
export default function DashboardLoading() {
  return (
    <div className="min-h-svh bg-[#0a0a0a] px-5 py-10 text-white lg:px-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        <div className="h-7 w-48 animate-pulse rounded-lg bg-white/10" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className="h-24 animate-pulse rounded-xl border border-white/10 bg-[#121212]"
            />
          ))}
        </div>
        <div className="h-40 animate-pulse rounded-xl border border-white/10 bg-[#121212]" />
      </div>
    </div>
  )
}
