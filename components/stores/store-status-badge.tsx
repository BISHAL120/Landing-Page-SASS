import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type { StoreStatus } from "@/lib/stores/queries"

const STATUS_STYLES: Record<StoreStatus, string> = {
  DRAFT: "border-white/20 text-white/60",
  PUBLISHED: "border-emerald-500/40 text-emerald-400",
  UNPUBLISHED: "border-amber-500/40 text-amber-400",
  SUSPENDED: "border-red-500/40 text-red-400",
}

const STATUS_LABELS: Record<StoreStatus, string> = {
  DRAFT: "Draft",
  PUBLISHED: "Published",
  UNPUBLISHED: "Unpublished",
  SUSPENDED: "Suspended",
}

export function StoreStatusBadge({ status }: { status: StoreStatus }) {
  return (
    <Badge variant="outline" className={cn("border", STATUS_STYLES[status])}>
      {STATUS_LABELS[status]}
    </Badge>
  )
}
