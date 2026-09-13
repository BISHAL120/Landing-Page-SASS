import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { Package01Icon } from "@hugeicons/core-free-icons"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  getWorkspaceLibrary,
  type LibrarySource,
} from "@/lib/marketplace/queries"
import { SECTION_CATEGORY_LABELS, type SectionCategory } from "@/lib/sections/types"
import { listStores } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * What the workspace owns.
 *
 * Ownership is recorded when a section is used on a page, so this is the
 * workspace's history of sections rather than a shopping cart. Placements are
 * derived from the page documents, which is why removing a section from a page
 * happens in the editor and not here.
 */

const SOURCE_LABELS: Record<LibrarySource, string> = {
  FREE: "Free",
  PLAN: "Included in your plan",
  GRANT: "Granted",
  PURCHASE: "Purchased",
}

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { workspace } = await requireWorkspaceBySlug(workspaceSlug)

  const [library, stores] = await Promise.all([
    getWorkspaceLibrary(workspace.id),
    listStores(workspace.id),
  ])

  const storeNames = new Map(stores.map((store) => [store.id, store.name]))
  const firstStore = stores[0]

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Your library
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {library.length === 0
              ? "Sections you use appear here."
              : `${library.length} ${
                  library.length === 1 ? "section" : "sections"
                } available to this workspace.`}
          </p>
        </div>

        <Button
          asChild
          variant="outline"
          className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
        >
          <Link href={`/dashboard/${workspaceSlug}/marketplace`}>
            Browse the marketplace
          </Link>
        </Button>
      </div>

      {library.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <HugeiconsIcon
            icon={Package01Icon}
            className="size-6 text-white/25"
          />
          <h2 className="text-lg font-semibold tracking-tight text-white">
            Nothing here yet
          </h2>
          <p className="mx-auto max-w-md text-sm text-white/50">
            Add a section to a page and it becomes part of this workspace&rsquo;s
            library, ready to use again on any store.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {library.map((entry) => {
            const usedOn = entry.installedStoreIds
              .map((id) => ({ id, name: storeNames.get(id) }))
              .filter(
                (store): store is { id: string; name: string } =>
                  typeof store.name === "string"
              )

            return (
              <li
                key={entry.variantId}
                className="flex flex-wrap items-start justify-between gap-4 px-4 py-4"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white">{entry.name}</p>
                  <p className="mt-0.5 text-xs text-white/40">
                    {SECTION_CATEGORY_LABELS[entry.category as SectionCategory] ??
                      entry.category}
                  </p>

                  {usedOn.length === 0 ? (
                    <p className="mt-2 text-xs text-white/35">
                      Not on a page right now.
                    </p>
                  ) : (
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/45">
                      On
                      {usedOn.map((store, index) => (
                        <span key={store.id}>
                          <Link
                            href={`/dashboard/${workspaceSlug}/stores/${store.id}/editor`}
                            className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
                          >
                            {store.name}
                          </Link>
                          {index < usedOn.length - 1 && ","}
                        </span>
                      ))}
                    </p>
                  )}
                </div>

                <Badge
                  variant="outline"
                  className="shrink-0 border-white/15 text-white/60"
                >
                  {entry.ownedSource
                    ? SOURCE_LABELS[entry.ownedSource]
                    : SOURCE_LABELS.FREE}
                </Badge>
              </li>
            )
          })}
        </ul>
      )}

      {library.length > 0 && firstStore && (
        <p className="text-xs text-white/40">
          To take a section off a page, open that page in the{" "}
          <Link
            href={`/dashboard/${workspaceSlug}/stores/${firstStore.id}/editor`}
            className="text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            editor
          </Link>
          . Removing it does not remove it from your library.
        </p>
      )}
    </div>
  )
}

export default Page
