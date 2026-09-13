import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { listWorkspaces } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Every workspace on the platform.
 *
 * Search is a plain GET form rather than a client component: it survives a
 * reload, it can be linked to, and there is nothing to debounce on a list an
 * operator uses occasionally.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; offset?: string }>
}) => {
  const { q, offset } = await searchParams
  const query = q?.trim() ?? ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { workspaces, total } = await listWorkspaces({
    query,
    offset: pageOffset,
  })

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Workspaces
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {total === 0
              ? "Nothing matches."
              : `${formatNumber(total)} ${total === 1 ? "workspace" : "workspaces"}.`}
          </p>
        </div>

        <form action="/admin/workspaces" method="get" className="flex items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="workspace-search">
              Search
            </label>
            <input
              id="workspace-search"
              name="q"
              defaultValue={query}
              placeholder="Slug or name"
              className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
            />
          </div>

          <Button
            type="submit"
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A]"
          >
            Search
          </Button>
        </form>
      </div>

      {workspaces.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No workspaces
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {query
              ? "Nothing matches that search. Try a different slug or name."
              : "Nobody has created a workspace yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {workspaces.map((workspace) => (
            <li key={workspace.id}>
              <Link
                href={`/admin/workspaces/${workspace.id}`}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">
                    {workspace.name}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-white/40">
                    {workspace.slug} · since {formatDate(workspace.createdAt)}
                  </p>
                  {workspace.status === "SUSPENDED" && (
                    <p className="mt-1 text-xs text-amber-300/80">
                      {workspace.suspendedReason ?? "Suspended"}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-4">
                  <span className="text-xs text-white/45">
                    {formatNumber(workspace.stores)}{" "}
                    {workspace.stores === 1 ? "store" : "stores"} ·{" "}
                    {formatNumber(workspace.members)}{" "}
                    {workspace.members === 1 ? "member" : "members"}
                  </span>

                  <span className="w-24 text-right text-sm text-white/60">
                    {workspace.planName ?? "No plan"}
                  </span>

                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      workspace.status === "ACTIVE"
                        ? "text-emerald-400"
                        : "text-amber-300"
                    )}
                  >
                    {workspace.status}
                  </Badge>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/workspaces"
        params={{ q: query || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
