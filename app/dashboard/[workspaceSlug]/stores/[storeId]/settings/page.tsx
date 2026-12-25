import Link from "next/link"
import { notFound } from "next/navigation"

import { StoreSettingsForm } from "@/components/stores/store-settings-form"
import { getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * A store's public-facing details (requirement 11.3).
 *
 * Gated on `store.manage`, which ADMIN and OWNER hold; the row-level policy on
 * `store_settings` enforces the same boundary in the database.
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

  const detail = await getStoreDetail(workspace.id, storeId)

  if (!detail) {
    notFound()
  }

  const { store, settings } = detail

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href={`/dashboard/${workspaceSlug}/stores/${store.id}`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to {store.name}
        </Link>
        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-white">
          Store settings
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          How your store presents itself to shoppers and to search engines.
        </p>
      </div>

      <StoreSettingsForm
        workspaceSlug={workspaceSlug}
        storeId={store.id}
        defaultValues={{
          tagline: settings?.tagline ?? "",
          description: settings?.description ?? "",
          contactEmail: settings?.contact_email ?? "",
          supportUrl: settings?.support_url ?? "",
          seoTitle: settings?.seo_title ?? "",
          seoDescription: settings?.seo_description ?? "",
          whatsappNumber: settings?.whatsapp_number ?? "",
          duplicateWindowMinutes: settings?.duplicate_window_minutes ?? 60,
          analyticsConsentMode: settings?.analytics_consent_mode ?? "OPTIONAL",
          deliveryInsideDhaka: (settings?.delivery_inside_dhaka_minor ?? 0) / 100,
          deliveryOutsideDhaka:
            (settings?.delivery_outside_dhaka_minor ?? 0) / 100,
          freeDeliveryThreshold:
            settings?.free_delivery_threshold_minor !== null &&
            settings?.free_delivery_threshold_minor !== undefined
              ? settings.free_delivery_threshold_minor / 100
              : null,
          codEnabled: settings?.cod_enabled ?? false,
          codAdvanceType: settings?.cod_advance_type ?? "NONE",
          codAdvanceFixed: (settings?.cod_advance_fixed_minor ?? 0) / 100,
          codAdvancePercent: settings?.cod_advance_percent ?? 0,
          codBkashNumber: settings?.cod_bkash_number ?? "",
          codNagadNumber: settings?.cod_nagad_number ?? "",
        }}
      />
    </div>
  )
}

export default Page
