import { IncompleteOrdersList } from "@/components/offers/incomplete-orders-list"
import { listIncompleteOrders } from "@/lib/offers/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * Incomplete checkout leads. Any member with order.view can see them; only
 * order.manage (OWNER/ADMIN) can mark one recovered.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "order.view"
  )

  const orders = await listIncompleteOrders(workspace.id)

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
          Incomplete orders
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Shoppers who entered a name and phone at checkout but did not finish
          paying. Call or message them on WhatsApp to recover the sale.
        </p>
      </div>

      <IncompleteOrdersList workspaceSlug={workspaceSlug} orders={orders} />
    </div>
  )
}

export default Page
