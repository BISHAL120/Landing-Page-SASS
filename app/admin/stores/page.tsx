import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ADMIN_STORE_STATUSES, listStores } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { PLATFORM_DOMAIN } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * Every store on the platform.
 *
 * Store suspension used to live only on its workspace's page, which meant an
 * operator starting from a support ticket had to know the workspace first. This
 * is the address-first view: search by the subdomain a customer quoted, and the
 * workspace follows.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; offset?: string }>
}) => {
  const { q, status, offset } = await searchParams
  const query = q?.trim() ?? ""
  const known = (ADMIN_STORE_STATUSES as readonly string[]).includes(status ?? "")
  const active = known ? (status ?? "") : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { stores, total } = await listStores({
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

    return suffix ? `/admin/stores?${suffix}` : "/admin/stores"
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Stores
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {total === 0
              ? "Nothing matches."
              : `${formatNumber(total)} ${total === 1 ? "store" : "stores"}.`}
          </p>
        </div>

        <form action="/admin/stores" method="get" className="flex items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="store-search">
              Search
            </label>
            <input
              id="store-search"
              name="q"
              defaultValue={query}
              placeholder="Name or subdomain"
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
        {["", ...ADMIN_STORE_STATUSES].map((value) => (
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

      {stores.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No stores
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {query || active
              ? "Nothing matches that search and status."
              : "Nobody has created a store yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {stores.map((store) => (
            <li key={store.id}>
              <Link
                href={`/admin/stores/${store.id}`}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">
                    {store.name}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-white/40">
                    {store.subdomain}.{PLATFORM_DOMAIN} ·{" "}
                    {store.workspaceName} · since {formatDate(store.createdAt)}
                  </p>
                </div>

                <Badge
                  variant="outline"
                  className={cn(
                    "shrink-0 border-white/15",
                    store.status === "PUBLISHED"
                      ? "text-emerald-400"
                      : store.status === "SUSPENDED"
                        ? "text-amber-300"
                        : "text-white/60"
                  )}
                >
                  {store.status}
                </Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/stores"
        params={{ q: query || undefined, status: active || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
