import Link from "next/link"
import { notFound } from "next/navigation"

import { PageEditor } from "@/components/pages/page-editor"
import { getCatalog, sectionAccessMap } from "@/lib/marketplace/queries"
import { storefrontUrl } from "@/lib/storefront/host"
import { canonicalHostname, getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getPageEditorState, toStorefrontData } from "@/lib/pages/queries"
import { PAGE_SCHEMA_VERSION, type PageDocument } from "@/lib/sections/types"

/**
 * The page editor.
 *
 * Gated on page.edit, which ADMIN and OWNER hold. The storefront and the
 * publishing functions enforce the same boundary server-side; this only decides
 * what the dashboard offers to render.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
}) => {
  const { workspaceSlug, storeId } = await params

  const { workspace } = await requireWorkspaceBySlug(workspaceSlug, "page.edit")

  const [detail, pageState, catalog] = await Promise.all([
    getStoreDetail(workspace.id, storeId),
    getPageEditorState(workspace.id, storeId),
    // Resolved on the server so the picker knows what this workspace may add
    // without asking the database per section.
    getCatalog(workspace.id),
  ])

  if (!detail) {
    notFound()
  }

  const { store } = detail

  // The canonical hostname, so the editor previews the address a shopper is
  // actually sent to: a custom domain takes precedence over the platform
  // subdomain once it is canonical. storefrontUrl() translates the stored
  // hostname into the address this environment actually serves.
  const storefrontUrlValue = storefrontUrl(
    canonicalHostname(store, detail.domains)
  )

  const document = (pageState.draft.document as PageDocument | undefined) ?? {
    schemaVersion: PAGE_SCHEMA_VERSION,
    sections: [],
  }

  return (
    // Deliberately not a fixed height. The page scrolls normally until the
    // publish bar reaches the header; from there the bar pins and the panes
    // take over the scrolling. Constraining this to the viewport would remove
    // that first phase entirely.
    <div className="flex flex-col gap-6">
      <div className="lg:shrink-0">
        <Link
          href={`/dashboard/${workspaceSlug}/stores/${store.id}`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to {store.name}
        </Link>

        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-white">
          Design your page
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Build the landing page from ready-made sections. Changes save
          automatically; publishing makes them public.
        </p>
      </div>

      {/* Keyed on the stored revision so a refresh after a conflict remounts
          the editor with the server's document instead of leaving the local one
          in place. Autosaves do not change this, because they do not re-render
          the server component. */}
      <PageEditor
        key={`${pageState.pageId}-${pageState.draft.revision}`}
        workspaceId={workspace.id}
        workspaceSlug={workspaceSlug}
        storeId={store.id}
        storefrontUrl={storefrontUrlValue}
        initialDocument={document}
        initialRevision={pageState.draft.revision}
        initialPublications={pageState.publications}
        isPublished={store.status === "PUBLISHED"}
        sectionAccess={sectionAccessMap(catalog.entries)}
        data={toStorefrontData(detail, storefrontUrlValue)}
      />
    </div>
  )
}

export default Page
