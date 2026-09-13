import Link from "next/link"

import { Button } from "@/components/ui/button"
import { ADMIN_PAGE_SIZE } from "@/lib/admin/queries"
import { formatNumber } from "@/lib/format"

/**
 * Newer/Older paging for an operator list.
 *
 * Takes the base path and the current filters so a page change keeps the search
 * or status filter: a "next page" that silently clears the filter is worse than
 * no pager at all.
 */
export function AdminPager({
  base,
  params,
  offset,
  total,
}: {
  base: string
  params?: Record<string, string | undefined>
  offset: number
  total: number
}) {
  if (total <= ADMIN_PAGE_SIZE) {
    return null
  }

  const href = (nextOffset: number) => {
    const query = new URLSearchParams()

    for (const [key, value] of Object.entries(params ?? {})) {
      if (value) {
        query.set(key, value)
      }
    }

    if (nextOffset > 0) {
      query.set("offset", String(nextOffset))
    }

    const suffix = query.toString()

    return suffix ? `${base}?${suffix}` : base
  }

  const first = offset + 1
  const last = Math.min(offset + ADMIN_PAGE_SIZE, total)

  return (
    <div className="flex items-center justify-between gap-4">
      <p className="text-xs text-white/40">
        Showing {formatNumber(first)}–{formatNumber(last)} of{" "}
        {formatNumber(total)}
      </p>

      <div className="flex items-center gap-2">
        {offset > 0 && (
          <Button
            asChild
            variant="outline"
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            <Link href={href(Math.max(0, offset - ADMIN_PAGE_SIZE))}>Newer</Link>
          </Button>
        )}

        {last < total && (
          <Button
            asChild
            variant="outline"
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            <Link href={href(offset + ADMIN_PAGE_SIZE)}>Older</Link>
          </Button>
        )}
      </div>
    </div>
  )
}
