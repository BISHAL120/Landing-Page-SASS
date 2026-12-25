import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import {
  DUPLICATE_REASON_LABELS,
  type DuplicateReason,
} from "@/lib/orderops/duplicates"
import type { DuplicateOrderFlag } from "@/lib/orderops/types"

function reasonsText(reasons: readonly DuplicateReason[]): string {
  return reasons.map((reason) => DUPLICATE_REASON_LABELS[reason]).join(", ")
}

export function DuplicateWarningBadge({
  flag,
}: {
  flag: DuplicateOrderFlag | null | undefined
}) {
  if (!flag) {
    return null
  }

  return (
    <Badge
      variant="outline"
      title={`Possible duplicate within ${flag.windowMinutes} minutes: ${reasonsText(flag.reasons)}`}
      className="border-amber-500/40 bg-amber-500/[0.08] text-amber-300"
    >
      Possible duplicate
    </Badge>
  )
}

export function DuplicateWarningBanner({
  workspaceSlug,
  flag,
}: {
  workspaceSlug: string
  flag: DuplicateOrderFlag | null | undefined
}) {
  if (!flag) {
    return null
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3">
      <p className="text-sm text-amber-200">
        <span className="font-medium">Possible duplicate order.</span> Same
        phone and store within {flag.windowMinutes} minutes &mdash;{" "}
        {reasonsText(flag.reasons)}. This is a warning only; the order was still
        accepted.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {flag.matchingOrderIds.map((orderId) => (
          <Link
            key={orderId}
            href={`/dashboard/${workspaceSlug}/orders/${orderId}`}
            className="rounded-md border border-amber-500/30 px-2 py-1 font-mono text-[11px] text-amber-200 transition-colors hover:bg-amber-500/10"
          >
            View matching order
          </Link>
        ))}
      </div>
    </div>
  )
}
