import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { Store01Icon } from "@hugeicons/core-free-icons"

import { StoreStatusBadge } from "@/components/stores/store-status-badge"
import { StorefrontActions } from "@/components/stores/storefront-actions"
import { Button } from "@/components/ui/button"
import { formatPrice } from "@/lib/stores/schema"
import { storefrontUrl } from "@/lib/storefront/host"
import { hasPermission } from "@/lib/permissions"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { listStores } from "@/lib/stores/queries"
import { getStoreAllowance } from "@/lib/stores/queries"

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { membership, workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "store.manage"
  )

  const [stores, allowance] = await Promise.all([
    listStores(workspace.id),
    getStoreAllowance(workspace.id),
  ])

  const canCreate = hasPermission(membership.role, "store.create")

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Stores
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {allowance.limit === null
              ? "Unlimited stores on your plan."
              : `${allowance.used} of ${allowance.limit} used on your plan.`}
          </p>
        </div>

        {canCreate && allowance.canCreate && (
          <Button
            asChild
            className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
          >
            <Link href={`/dashboard/${workspaceSlug}/stores/new`}>
              Create Store
            </Link>
          </Button>
        )}
      </div>

      {stores.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <span className="flex size-14 items-center justify-center rounded-full border border-[#FF5C00]/40 bg-[#FF5C00]/10">
            <HugeiconsIcon
              icon={Store01Icon}
              className="size-6 text-[#FF5C00]"
            />
          </span>

          <div>
            <h2 className="text-lg font-semibold tracking-tight text-white">
              No stores yet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-white/50">
              A store is a single-product landing page that shoppers can buy
              from. Create your first one to choose its web address.
            </p>
          </div>

          {canCreate ? (
            <Button
              asChild
              className="mt-2 h-11 rounded-lg bg-[#FF5C00] px-6 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
            >
              <Link href={`/dashboard/${workspaceSlug}/stores/new`}>
                Create your first store
              </Link>
            </Button>
          ) : (
            <p className="text-xs text-white/40">
              Your plan is included with a store slot, ask a workspace owner to
              create one.
            </p>
          )}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {stores.map((store) => (
            <li
              key={store.id}
              className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  {/* The title is the link rather than the whole card: the card
                      also holds a visit link and a copy button, and nesting
                      those inside a card-wide anchor is both invalid HTML and
                      a coin toss for whichever action the click lands on. */}
                  <Link
                    href={`/dashboard/${workspaceSlug}/stores/${store.id}`}
                    className="truncate text-sm font-semibold text-white transition-colors hover:text-[#FF5C00]"
                  >
                    {store.name}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-white/50">
                    {store.productTitle ? (
                      <>
                        {store.productTitle}
                        {store.priceMinor !== null && (
                          <span className="text-white/70">
                            {" · "}
                            {formatPrice(store.priceMinor, store.currency)}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-white/35">Product not added yet</span>
                    )}
                  </p>
                </div>
                <StoreStatusBadge status={store.status} />
              </div>

              <StorefrontActions
                url={storefrontUrl(store.hostname)}
                isLive={store.status === "PUBLISHED"}
              />
            </li>
          ))}
        </ul>
      )}

      {!allowance.canCreate && (
        <p className="text-xs text-white/40">
          You have used every store slot on your plan. Upgrade to add more.
        </p>
      )}
    </div>
  )
}

export default Page
