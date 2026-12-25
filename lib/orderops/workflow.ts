export const ORDER_CONFIRMATION_STATES = [
  "PENDING_CALL",
  "CONFIRMED",
  "UNREACHABLE",
  "CANCELLED_BY_CUSTOMER",
] as const

export type OrderConfirmationState = (typeof ORDER_CONFIRMATION_STATES)[number]

export const ORDER_CONFIRMATION_LABELS: Record<OrderConfirmationState, string> = {
  PENDING_CALL: "Pending call",
  CONFIRMED: "Confirmed",
  UNREACHABLE: "Unreachable",
  CANCELLED_BY_CUSTOMER: "Cancelled by customer",
}

export const ORDER_CONFIRMATION_LABELS_BN: Record<OrderConfirmationState, string> = {
  PENDING_CALL: "কল বাকি",
  CONFIRMED: "নিশ্চিত",
  UNREACHABLE: "যোগাযোগ হয়নি",
  CANCELLED_BY_CUSTOMER: "গ্রাহক বাতিল করেছেন",
}

/**
 * Valid confirmation transitions. Mirrors the database function
 * `public.is_valid_confirmation_transition`; both sides reject anything else.
 */
export const ORDER_CONFIRMATION_TRANSITIONS: Record<
  OrderConfirmationState,
  readonly OrderConfirmationState[]
> = {
  PENDING_CALL: ["CONFIRMED", "UNREACHABLE", "CANCELLED_BY_CUSTOMER"],
  UNREACHABLE: ["PENDING_CALL", "CONFIRMED", "CANCELLED_BY_CUSTOMER"],
  CONFIRMED: ["CANCELLED_BY_CUSTOMER"],
  CANCELLED_BY_CUSTOMER: [],
}

export function isOrderConfirmationState(
  value: unknown
): value is OrderConfirmationState {
  return (
    typeof value === "string" &&
    (ORDER_CONFIRMATION_STATES as readonly string[]).includes(value)
  )
}

export function nextConfirmationStates(
  from: OrderConfirmationState
): readonly OrderConfirmationState[] {
  return ORDER_CONFIRMATION_TRANSITIONS[from]
}

export function isValidConfirmationTransition(
  from: OrderConfirmationState,
  to: OrderConfirmationState
): boolean {
  if (from === to) {
    return false
  }

  return ORDER_CONFIRMATION_TRANSITIONS[from].includes(to)
}
