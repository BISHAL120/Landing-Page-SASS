import { MarketplaceAdmin } from "@/components/admin/marketplace-admin"
import {
  listMarketplaceCatalog,
  listMarketplaceGrants,
} from "@/lib/admin/queries"

const Page = async () => {
  const [variants, grants] = await Promise.all([
    listMarketplaceCatalog(),
    listMarketplaceGrants(),
  ])

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Marketplace
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Publish sections, set how each is obtained, and grant access.
        </p>
      </div>

      <MarketplaceAdmin variants={variants} grants={grants} />
    </div>
  )
}

export default Page
