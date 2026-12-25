import { notFound } from "next/navigation"

import { PackingLabelDocument } from "@/components/orderops/print-documents"
import { getOrderForPrint } from "@/lib/orderops/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; orderId: string }>
}) => {
  const { workspaceSlug, orderId } = await params
  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "order.view"
  )

  const data = await getOrderForPrint(workspace.id, orderId)

  if (!data) {
    notFound()
  }

  return <PackingLabelDocument data={data} />
}

export default Page
