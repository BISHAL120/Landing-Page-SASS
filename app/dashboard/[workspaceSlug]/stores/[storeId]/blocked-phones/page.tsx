import Link from "next/link"
import { notFound } from "next/navigation"

import { BlockedPhoneManager } from "@/components/orderops/blocked-phone-manager"
import { listBlockedPhones } from "@/lib/orderops/queries"
import { getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
}) => {
  const { workspaceSlug, storeId } = await params
  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "order.manage"
  )

  const detail = await getStoreDetail(workspace.id, storeId)

  if (!detail) {
    notFound()
  }

  const phones = await listBlockedPhones(workspace.id, storeId)

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href={`/dashboard/${workspaceSlug}/stores/${detail.store.id}`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to {detail.store.name}
        </Link>
        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-white">
          Blocked phone numbers
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Numbers blocked here are refused at checkout for this store only. The
          check runs server-side in the order function, not only in the browser.
        </p>
      </div>

      <BlockedPhoneManager
        workspaceSlug={workspaceSlug}
        storeId={detail.store.id}
        phones={phones}
      />
    </div>
  )
}

export default Page
