import Link from "next/link"
import { notFound } from "next/navigation"

import { ConversionSettingsForm } from "@/components/stores/conversion-settings"
import { getConversionIntegration } from "@/lib/conversions/queries"
import { canUseFeature } from "@/lib/entitlements/service"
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
    "integration.manage"
  )

  // Confirms the store belongs to this workspace before anything is read for
  // it: the slug is a URL segment, and RLS is the backstop rather than the
  // first check.
  const detail = await getStoreDetail(workspace.id, storeId)

  if (!detail) {
    notFound()
  }

  // The entitlement is enforced in the database too; this only decides what the
  // page offers, so a Free workspace is told rather than shown a form whose
  // submit is guaranteed to be refused.
  const [settings, canTrack] = await Promise.all([
    getConversionIntegration(storeId),
    canUseFeature(workspace.id, "integrations.meta_conversion"),
  ])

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

      {settings.error && (
        <p className="max-w-2xl rounded-lg border border-amber-500/30 bg-amber-500/[0.07] p-3 text-sm text-amber-200/90">
          Your tracking configuration could not be read: {settings.error}
        </p>
      )}

      {canTrack ? (
        <ConversionSettingsForm
          workspaceSlug={workspaceSlug}
          storeId={detail.store.id}
          settings={settings}
        />
      ) : (
        <div className="max-w-2xl rounded-xl border border-dashed border-white/15 p-5">
          <p className="text-sm text-white/60">
            Meta conversion tracking is not included in your current plan. You can
            add it by upgrading from the billing page.
          </p>
        </div>
      )}
    </div>
  )
}

export default Page
