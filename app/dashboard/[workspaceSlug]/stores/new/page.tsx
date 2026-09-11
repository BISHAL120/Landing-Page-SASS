import Link from "next/link"
import { redirect } from "next/navigation"

import CreateStoreForm from "@/components/stores/create-store-form"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getStoreAllowance } from "@/lib/stores/queries"

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params

  // Creating a store consumes a plan slot, so it needs store.create.
  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "store.create"
  )

  const allowance = await getStoreAllowance(workspace.id)

  // Send them back to the list rather than showing a form whose submit is
  // guaranteed to fail.
  if (!allowance.canCreate) {
    redirect(`/dashboard/${workspaceSlug}/stores`)
  }

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href={`/dashboard/${workspaceSlug}/stores`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to stores
        </Link>
        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-white">
          Create a store
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Give it a name and a web address. You can add the product and design
          the page next.
        </p>
      </div>

      <div className="max-w-lg rounded-xl border border-white/10 bg-[#121212] p-5 sm:p-6">
        <CreateStoreForm
          workspaceId={workspace.id}
          workspaceSlug={workspaceSlug}
          remaining={allowance.remaining}
          limit={allowance.limit}
        />
      </div>
    </div>
  )
}

export default Page
