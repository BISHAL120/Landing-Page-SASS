import { createClient } from "@/lib/supabase/server"

/**
 * Commerce figures for the workspace overview.
 *
 * Read through one aggregate function rather than by counting tables from the
 * client: the counts span every store in the workspace, and revenue has to be
 * summed in the database rather than by pulling every paid order into the
 * application.
 */
export type CommerceSummary = {
  ordersTotal: number
  ordersAwaitingPayment: number
  ordersPaid: number
  customersTotal: number
  /** Paid revenue by currency: `{ USD: 12500 }` is $125.00. */
  revenueByCurrency: Record<string, number>
}

const EMPTY: CommerceSummary = {
  ordersTotal: 0,
  ordersAwaitingPayment: 0,
  ordersPaid: 0,
  customersTotal: 0,
  revenueByCurrency: {},
}

export async function getCommerceSummary(
  workspaceId: string
): Promise<CommerceSummary> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_commerce_summary", {
    target_workspace_id: workspaceId,
  })

  const row = data?.[0]

  // A dashboard that cannot read its own counters should render zeros, not
  // fail: the page has plenty else to show, and an error here is not actionable
  // for a merchant.
  if (error || !row) {
    return EMPTY
  }

  return {
    ordersTotal: row.orders_total ?? 0,
    ordersAwaitingPayment: row.orders_awaiting_payment ?? 0,
    ordersPaid: row.orders_paid ?? 0,
    customersTotal: row.customers_total ?? 0,
    revenueByCurrency: (row.revenue_by_currency ?? {}) as Record<string, number>,
  }
}
