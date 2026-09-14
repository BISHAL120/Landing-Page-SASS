import Link from "next/link"
import { notFound } from "next/navigation"

import { DomainManager } from "@/components/stores/domain-manager"
import { listStoreDomains } from "@/lib/domains/queries"
import { canUseFeature } from "@/lib/entitlements/service"
import { getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * A store's web addresses (requirement 14.2).
 *
 * Gated on `store.manage`, which ADMIN and OWNER hold; the database re-checks
 * membership and the plan inside every function the form calls.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
}) => {
  const { workspaceSlug, storeId } = await params

  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "domain.manage"
  )

  const detail = await getStoreDetail(workspace.id, storeId)

  if (!detail) {
    notFound()
  }

  // The plan is checked here as well as in the database, so a Free workspace is
  // told rather than shown a form whose submit is refused.
  const [domains, canAddDomains] = await Promise.all([
    listStoreDomains(detail.store.id),
    canUseFeature(workspace.id, "domains.custom"),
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
          Web addresses
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Your store is always reachable on its platform subdomain. Add a domain
          you own to serve it from your own address instead.
        </p>
      </div>

      <DomainManager
        workspaceSlug={workspaceSlug}
        storeId={detail.store.id}
        domains={domains}
        canAddDomains={canAddDomains}
      />
    </div>
  )
}

export default Page
