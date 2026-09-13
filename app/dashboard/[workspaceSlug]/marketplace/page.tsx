import { CatalogBrowser } from "@/components/marketplace/catalog-browser"
import { getCatalog } from "@/lib/marketplace/queries"
import { hasPermission } from "@/lib/permissions"
import { listStores } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * The marketplace.
 *
 * Browsable by any member; adding a section happens in the page editor, which is
 * where a section has somewhere to go. Gated on membership rather than a
 * permission so a STAFF member can see what the workspace has, with the actions
 * withheld rather than the page.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { workspace, membership } = await requireWorkspaceBySlug(workspaceSlug)

  const [{ entries, allowance }, stores] = await Promise.all([
    getCatalog(workspace.id),
    listStores(workspace.id),
  ])

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
          Marketplace
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Ready-made sections to build your landing pages from. Add one while
          editing a page.
        </p>
      </div>

      <CatalogBrowser
        entries={entries}
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        workspaceSlug={workspaceSlug}
        canEdit={hasPermission(membership.role, "page.edit")}
        allowance={allowance}
      />
    </div>
  )
}

export default Page
