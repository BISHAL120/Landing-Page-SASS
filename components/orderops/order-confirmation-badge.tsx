import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import {
  ORDER_CONFIRMATION_LABELS,
  ORDER_CONFIRMATION_LABELS_BN,
  ORDER_CONFIRMATION_STATES,
  type OrderConfirmationState,
} from "@/lib/orderops/workflow"

export const CONFIRMATION_FILTERS: {
  value: OrderConfirmationState | "ALL"
  label: string
}[] = [
  { value: "ALL", label: "All" },
  ...ORDER_CONFIRMATION_STATES.map((state) => ({
    value: state,
    label: ORDER_CONFIRMATION_LABELS[state],
  })),
]

const STATE_STYLES: Record<OrderConfirmationState, string> = {
  PENDING_CALL: "border-amber-500/40 text-amber-300",
  CONFIRMED: "border-emerald-500/40 text-emerald-300",
  UNREACHABLE: "border-red-500/40 text-red-300",
  CANCELLED_BY_CUSTOMER: "border-white/20 text-white/50",
}

export function OrderConfirmationBadge({
  state,
}: {
  state: OrderConfirmationState
}) {
  return (
    <Badge
      variant="outline"
      title={ORDER_CONFIRMATION_LABELS_BN[state]}
      className={cn("border", STATE_STYLES[state])}
    >
      {ORDER_CONFIRMATION_LABELS[state]}
    </Badge>
  )
}
