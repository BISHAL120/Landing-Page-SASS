import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { listProfiles } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Every account on the platform.
 *
 * Accounts are found by email, which is what an operator has when a merchant
 * writes in. The workspace count is there because "which tenant is this person
 * in" is the next question, and a second search would be a wasted round trip.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; offset?: string }>
}) => {
  const { q, offset } = await searchParams
  const query = q?.trim() ?? ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { profiles, total } = await listProfiles({ query, offset: pageOffset })

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Accounts
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {total === 0
              ? "Nothing matches."
              : `${formatNumber(total)} ${total === 1 ? "account" : "accounts"}.`}
          </p>
        </div>

        <form action="/admin/users" method="get" className="flex items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="account-search">
              Search
            </label>
            <input
              id="account-search"
              name="q"
              defaultValue={query}
              placeholder="Email address"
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

      {profiles.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No accounts
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {query
              ? "Nothing matches that email address."
              : "Nobody has signed up yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {profiles.map((profile) => (
            <li key={profile.id}>
              <Link
                href={`/admin/users/${profile.id}`}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">
                    {profile.fullName ?? profile.email}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-white/40">
                    {profile.email} · joined {formatDate(profile.createdAt)}
                  </p>
                  {profile.status === "SUSPENDED" && (
                    <p className="mt-1 text-xs text-amber-300/80">
                      {profile.suspendedReason ?? "Suspended"}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-4">
                  <span className="text-xs text-white/45">
                    {formatNumber(profile.workspaces)}{" "}
                    {profile.workspaces === 1 ? "workspace" : "workspaces"}
                  </span>

                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      profile.status === "ACTIVE"
                        ? "text-emerald-400"
                        : "text-amber-300"
                    )}
                  >
                    {profile.status}
                  </Badge>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/users"
        params={{ q: query || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
