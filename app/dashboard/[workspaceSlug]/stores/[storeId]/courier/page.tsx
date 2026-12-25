import Link from "next/link"
import { notFound } from "next/navigation"

import { CourierSettingsForm } from "@/components/stores/courier-settings"
import { getStoreCourierSettings } from "@/lib/courier/queries"
import { getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * A store's courier booking settings.
 *
 * One configuration per store and provider. Credentials are write-only:
 * encrypted at rest server-side and never returned to this page; the form shows
 * only whether a complete set is stored.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
}) => {
  const { workspaceSlug, storeId } = await params

  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "integration.manage"
  )

  const detail = await getStoreDetail(workspace.id, storeId)

  if (!detail) {
    notFound()
  }

  const settings = await getStoreCourierSettings(workspace.id, detail.store.id)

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
          Courier booking
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Connect this store to Steadfast, Pathao or RedX so you can book
          consignments and track deliveries from the order screen. Each store
          keeps its own encrypted credentials per provider.
        </p>
      </div>

      <CourierSettingsForm
        workspaceSlug={workspaceSlug}
        storeId={detail.store.id}
        settings={settings}
      />
    </div>
  )
}

export default Page
