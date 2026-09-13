import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ADMIN_DOMAIN_STATUSES, listDomains } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Hostname health across every store.
 *
 * Grouped by status, then hostname, ordered in SQL so paging is stable. The
 * verification/certificate retry lives with the domain phase — this is the
 * diagnostic view that says which hostnames need it.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; offset?: string }>
}) => {
  const { q, status, offset } = await searchParams
  const query = q?.trim() ?? ""
  const known = (ADMIN_DOMAIN_STATUSES as readonly string[]).includes(status ?? "")
  const active = known ? (status ?? "") : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { domains, total } = await listDomains({
    query,
    status: active,
    offset: pageOffset,
  })

  const statusHref = (value: string) => {
    const params = new URLSearchParams()

    if (query) {
      params.set("q", query)
    }

    if (value) {
      params.set("status", value)
    }

    const suffix = params.toString()

    return suffix ? `/admin/domains?${suffix}` : "/admin/domains"
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Domains
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {total === 0
              ? "Nothing matches."
              : `${formatNumber(total)} hostname${total === 1 ? "" : "s"}.`}
          </p>
        </div>

        <form action="/admin/domains" method="get" className="flex items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="domain-search">
              Search
            </label>
            <input
              id="domain-search"
              name="q"
              defaultValue={query}
              placeholder="Hostname"
              className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
            />
          </div>

          {active && <input type="hidden" name="status" value={active} />}

          <Button
            type="submit"
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A]"
          >
            Search
          </Button>
        </form>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {["", ...ADMIN_DOMAIN_STATUSES].map((value) => (
          <Link
            key={value || "all"}
            href={statusHref(value)}
            aria-current={active === value ? "true" : undefined}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              active === value
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
            )}
          >
            {value || "All"}
          </Link>
        ))}
      </div>

      {domains.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No domains
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {query || active
              ? "Nothing matches that search and status."
              : "No hostname has been added yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {domains.map((domain) => (
            <li
              key={domain.id}
              className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
            >
              <div className="min-w-0">
                <p className="truncate font-mono text-sm text-white/85">
                  {domain.hostname}
                </p>
                <p className="mt-0.5 text-xs text-white/40">
                  {domain.type}
                  {domain.isCanonical && " · canonical"}
                  {" · "}
                  <Link
                    href={`/admin/stores/${domain.storeId}`}
                    className="transition-colors hover:text-[#FF5C00]"
                  >
                    {domain.storeName}
                  </Link>
                  {" · "}
                  {domain.workspaceName}
                </p>
                {domain.lastError ? (
                  <p className="mt-1 max-w-xl text-xs text-red-300/80">
                    {domain.lastError}
                  </p>
                ) : (
                  domain.verifiedAt && (
                    <p className="mt-1 text-xs text-white/35">
                      Verified {formatDate(domain.verifiedAt)}
                    </p>
                  )
                )}
              </div>

              <Badge
                variant="outline"
                className={cn(
                  "shrink-0 border-white/15",
                  domain.status === "ACTIVE"
                    ? "text-emerald-400"
                    : domain.status === "FAILED"
                      ? "text-red-300"
                      : domain.status === "REMOVED"
                        ? "text-white/40"
                        : "text-amber-300"
                )}
              >
                {domain.status}
              </Badge>
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/domains"
        params={{ q: query || undefined, status: active || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
