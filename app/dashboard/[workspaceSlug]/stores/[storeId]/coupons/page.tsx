import Link from "next/link"
import { notFound } from "next/navigation"

import { CouponManager } from "@/components/offers/coupon-manager"
import { listCoupons } from "@/lib/offers/queries"
import { getStoreDetail } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * Per-store coupon management. Gated on store.manage (OWNER/ADMIN); the
 * database RLS policies enforce the same role boundary.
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

  const coupons = await listCoupons(workspace.id, storeId)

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
          Coupons
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Discount codes shoppers can enter at checkout. Percent or fixed BDT,
          with limits per store, per phone and total uses.
        </p>
      </div>

      <CouponManager
        workspaceSlug={workspaceSlug}
        storeId={detail.store.id}
        coupons={coupons}
      />
    </div>
  )
}

export default Page
