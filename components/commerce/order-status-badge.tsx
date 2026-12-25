import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type { OrderStatus, PaymentAttemptRow } from "@/lib/commerce/queries"

/**
 * Order status, in one place.
 *
 * The list, the detail page, the filter tabs and the customer's order history all
 * name the same states, so the wording lives here rather than being retyped at
 * each call site and drifting.
 */

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  DRAFT: "Draft",
  PENDING_PAYMENT: "Awaiting payment",
  PENDING_CONFIRMATION: "Pending confirmation",
  PAID: "Paid",
  PROCESSING: "Processing",
  COMPLETED: "Completed",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
  REFUND_PENDING: "Refund pending",
  REFUNDED: "Refunded",
}

const STATUS_STYLES: Record<OrderStatus, string> = {
  DRAFT: "border-white/20 text-white/60",
  // Amber rather than red: an unpaid order is usually a shopper mid-checkout,
  // not a problem.
  PENDING_PAYMENT: "border-amber-500/40 text-amber-400",
  PENDING_CONFIRMATION: "border-amber-500/40 text-amber-400",
  PAID: "border-emerald-500/40 text-emerald-400",
  PROCESSING: "border-sky-500/40 text-sky-400",
  COMPLETED: "border-white/20 text-white/70",
  FAILED: "border-red-500/40 text-red-400",
  CANCELLED: "border-white/15 text-white/40",
  REFUND_PENDING: "border-amber-500/40 text-amber-400",
  REFUNDED: "border-white/20 text-white/50",
}

/**
 * A payment attempt's own state, which is not the order's.
 *
 * Separate wording from the order statuses because the two answer different
 * questions: an order can be awaiting payment while an attempt has already
 * failed, and reading "FAILED" next to an order that is still open is confusing.
 */
export const PAYMENT_ATTEMPT_LABELS: Record<
  PaymentAttemptRow["status"],
  string
> = {
  CREATED: "Created",
  PENDING: "With the provider",
  SUCCEEDED: "Succeeded",
  FAILED: "Declined",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
}

/**
 * The statuses offered as filters, in the order a merchant thinks about them:
 * what needs attention, then what has been dealt with.
 */
export const ORDER_FILTERS: { value: OrderStatus | "ALL"; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "PENDING_PAYMENT", label: ORDER_STATUS_LABELS.PENDING_PAYMENT },
  {
    value: "PENDING_CONFIRMATION",
    label: ORDER_STATUS_LABELS.PENDING_CONFIRMATION,
  },
  { value: "PAID", label: ORDER_STATUS_LABELS.PAID },
  { value: "PROCESSING", label: ORDER_STATUS_LABELS.PROCESSING },
  { value: "COMPLETED", label: ORDER_STATUS_LABELS.COMPLETED },
  { value: "CANCELLED", label: ORDER_STATUS_LABELS.CANCELLED },
]

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return (
    <Badge variant="outline" className={cn("border", STATUS_STYLES[status])}>
      {ORDER_STATUS_LABELS[status]}
    </Badge>
  )
}
