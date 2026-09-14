import Link from "next/link"
import { notFound } from "next/navigation"

import { ConversionSettingsForm } from "@/components/stores/conversion-settings"
import { getConversionIntegration } from "@/lib/conversions/queries"
import { getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * A store's conversion tracking.
 *
 * One configuration per store (requirement 18.4), so a Pixel id or token set
 * here never applies to another store in the workspace. Gated on `store.manage`,
 * which ADMIN and OWNER hold; the database re-checks membership inside every
 * function the form calls.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
}) => {
  const { workspaceSlug, storeId } = await params

  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "store.manage"
  )

  // Confirms the store belongs to this workspace before anything is read for
  // it: the slug is a URL segment, and RLS is the backstop rather than the
  // first check.
  const detail = await getStoreDetail(workspace.id, storeId)

  if (!detail) {
    notFound()
  }

  const settings = await getConversionIntegration(storeId)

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
          Conversion tracking
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Connect this store to Meta so its page views and purchases show up in
          your ad reporting. Each store has its own Pixel and token.
        </p>
      </div>

      <ConversionSettingsForm
        workspaceSlug={workspaceSlug}
        storeId={detail.store.id}
        settings={settings}
      />
    </div>
  )
}

export default Page
