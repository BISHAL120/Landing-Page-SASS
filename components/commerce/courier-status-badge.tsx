import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import {
  COURIER_STATUS_LABELS,
  type CourierStatus,
} from "@/lib/courier/types"

const STATUS_STYLES: Record<CourierStatus, string> = {
  PENDING: "border-sky-500/40 text-sky-400",
  BOOKED: "border-sky-500/40 text-sky-400",
  FAILED: "border-red-500/40 text-red-400",
  IN_TRANSIT: "border-amber-500/40 text-amber-400",
  DELIVERED: "border-emerald-500/40 text-emerald-400",
  PARTIAL_DELIVERED: "border-emerald-500/40 text-emerald-400",
  RETURNED: "border-white/20 text-white/60",
  ON_HOLD: "border-amber-500/40 text-amber-400",
  CANCELLED: "border-white/15 text-white/40",
}

export function CourierStatusBadge({ status }: { status: CourierStatus }) {
  return (
    <Badge variant="outline" className={cn("border", STATUS_STYLES[status])}>
      {COURIER_STATUS_LABELS[status]}
    </Badge>
  )
}
