import Link from "next/link"
import { notFound } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  CheckmarkCircle01Icon,
  CircleIcon,
  Globe02Icon,
  Package01Icon,
} from "@hugeicons/core-free-icons"

import { FlashToast } from "@/components/stores/flash-toast"
import { PRODUCT_CREATED_VALUE } from "@/lib/stores/flash"
import { StoreStatusBadge } from "@/components/stores/store-status-badge"
import { Button } from "@/components/ui/button"
import { formatPrice } from "@/lib/stores/schema"
import { canUseFeature } from "@/lib/entitlements/service"
import { hasPermission } from "@/lib/permissions"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { canonicalHostname, getStoreDetail } from "@/lib/stores/queries"
import { storefrontUrl } from "@/lib/storefront/host"
import { getPageEditorState } from "@/lib/pages/queries"
import { PAGE_PUBLISHED_VALUE } from "@/lib/pages/flash"
import type { PageDocument } from "@/lib/sections/types"

/**
 * Setup checklist.
 *
 * Each step is either done, actionable now, or explicitly labelled as coming
 * later. A step that cannot be actioned yet must say so — an unlabelled dead
 * end is what makes an interface feel broken.
 */
function SetupStep({
  done,
  title,
  description,
  action,
}: {
  done: boolean
  title: string
  description: string
  action?: { label: string; href: string }
}) {
  return (
    <li className="flex items-start gap-3 px-4 py-4">
      <HugeiconsIcon
        icon={done ? CheckmarkCircle01Icon : CircleIcon}
        className={
          done
            ? "mt-0.5 size-5 shrink-0 text-emerald-400"
            : "mt-0.5 size-5 shrink-0 text-white/25"
        }
      />
      <div className="min-w-0 flex-1">
        <p
          className={
            done
              ? "text-sm font-medium text-white/60"
              : "text-sm font-medium text-white"
          }
        >
          {title}
        </p>
        <p className="mt-0.5 text-xs text-white/45">{description}</p>

        {action && !done && (
          <Link
            href={action.href}
            className="mt-2 inline-block text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            {action.label} →
          </Link>
        )}
      </div>
    </li>
  )
}

const Page = async ({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
  searchParams: Promise<{ product?: string; published?: string }>
}) => {
  const { workspaceSlug, storeId } = await params

  // Set by the form that did the work. Read here rather than toasted there,
  // because a redirect would swallow the confirmation.
  const flags = await searchParams
  const showProductCreated = flags.product === PRODUCT_CREATED_VALUE
  const showPublished = flags.published === PAGE_PUBLISHED_VALUE
  const { membership, workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "store.manage"
  )

  const [detail, pageState] = await Promise.all([
    getStoreDetail(workspace.id, storeId),
    getPageEditorState(workspace.id, storeId),
  ])

  if (!detail) {
    notFound()
  }

  const { store, product, domains } = detail
  const hostname = canonicalHostname(store, domains)
  const canManage = hasPermission(membership.role, "store.manage")
  const canEditPage = hasPermission(membership.role, "page.edit")
  const canTrackConversions = await canUseFeature(
    workspace.id,
    "integrations.meta_conversion"
  )

  const draftSections = (pageState.draft.document as PageDocument | undefined)
    ?.sections

  const sectionCount = Array.isArray(draftSections) ? draftSections.length : 0
  const isPublished = store.status === "PUBLISHED"

  // Every button on a landing page points at the checkout form, so a page without
  // one looks finished and cannot sell anything. Checked against the draft rather
  // than the published revision: the point is to say so before publishing, not
  // after.
  const hasCheckout =
    Array.isArray(draftSections) &&
    draftSections.some((section) => section.component === "checkout")

  const base = `/dashboard/${workspaceSlug}/stores/${store.id}`

  return (
    <div className="flex flex-col gap-8">
      {showProductCreated && (
        <FlashToast
          title="Product added successfully"
          description="Your store is ready for the next step."
        />
      )}

      {showPublished && (
        <FlashToast
          title="Your store is live"
          description={`Anyone can now visit ${hostname}.`}
        />
      )}

      <div>
        <Link
          href={`/dashboard/${workspaceSlug}/stores`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to stores
        </Link>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
              {store.name}
            </h1>
            <p className="mt-1 flex items-center gap-1.5 text-sm text-white/50">
              <HugeiconsIcon icon={Globe02Icon} className="size-4" />
              {hostname}
            </p>
          </div>
          <StoreStatusBadge status={store.status} />
        </div>
      </div>

      <section aria-labelledby="setup-heading" className="flex flex-col gap-4">
        <h2
          id="setup-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          Store setup
        </h2>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          <SetupStep
            done
            title="Store created"
            description={`Reserved at ${hostname}`}
          />

          <SetupStep
            done={Boolean(product)}
            title="Add your product"
            description={
              product
                ? `${product.title} · ${formatPrice(product.price_minor, product.currency)}`
                : "The one product this store sells, with its price and availability."
            }
            action={
              canManage
                ? { label: "Add product", href: `${base}/product` }
                : undefined
            }
          />

          <SetupStep
            done={sectionCount > 0}
            title="Design your page"
            description={
              sectionCount > 0
                ? `${sectionCount} ${sectionCount === 1 ? "section" : "sections"} arranged. Keep editing any time.`
                : "Assemble the landing page from ready-made sections."
            }
            action={
              canManage
                ? {
                    label: sectionCount > 0 ? "Edit page" : "Design your page",
                    href: `${base}/editor`,
                  }
                : undefined
            }
          />

          <SetupStep
            done={hasCheckout}
            title="Add a checkout form"
            description={
              hasCheckout
                ? "Shoppers can enter their details and pay."
                : "Without it there is nowhere for a shopper to order - the buttons on your page have nothing to lead to."
            }
            action={
              canEditPage
                ? {
                    label: hasCheckout ? "Open editor" : "Add checkout",
                    href: `${base}/editor`,
                  }
                : undefined
            }
          />

          <SetupStep
            done={isPublished}
            title="Publish"
            description={
              isPublished
                ? `Live at ${hostname}`
                : sectionCount > 0
                  ? "Put the store live on its web address."
                  : "Add sections to your page first."
            }
            action={
              canManage && isPublished
                ? { label: "View live store", href: storefrontUrl(hostname) }
                : canManage && sectionCount > 0
                  ? { label: "Publish your page", href: `${base}/editor` }
                  : undefined
            }
          />

          <SetupStep
            done={Boolean(
              detail.settings?.tagline || detail.settings?.contact_email
            )}
            title="Add your store details"
            description="The tagline, contact email and SEO text that shoppers and search engines see."
            action={
              canManage
                ? { label: "Store settings", href: `${base}/settings` }
                : undefined
            }
          />
        </ul>
      </section>

      <div className="grid gap-8 lg:grid-cols-2">
        <section
          aria-labelledby="product-heading"
          className="flex flex-col gap-4"
        >
          <h2
            id="product-heading"
            className="text-sm font-medium tracking-wide text-white/40 uppercase"
          >
            Product
          </h2>

          {product ? (
            <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
              <p className="text-sm font-semibold text-white">
                {product.title}
              </p>
              {product.description && (
                <p className="mt-1.5 text-sm text-white/50">
                  {product.description}
                </p>
              )}
              <p className="mt-3 text-lg font-semibold text-[#FF5C00]">
                {formatPrice(product.price_minor, product.currency)}
              </p>
              <p className="mt-1 text-xs text-white/40">
                Availability:{" "}
                {product.availability.replace("_", " ").toLowerCase()}
              </p>

              {canManage && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Button
                    asChild
                    variant="outline"
                    className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                  >
                    <Link href={`${base}/product`}>Edit product</Link>
                  </Button>
                  <Button
                    asChild
                    variant="outline"
                    className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                  >
                    <Link href={`${base}/coupons`}>Coupons</Link>
                  </Button>
                  <Button
                    asChild
                    variant="outline"
                    className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                  >
                    <Link href={`${base}/blocked-phones`}>Blocked phones</Link>
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-white/15 p-6">
              <span className="flex size-11 items-center justify-center rounded-lg border border-[#FF5C00]/40 bg-[#FF5C00]/10">
                <HugeiconsIcon
                  icon={Package01Icon}
                  className="size-5 text-[#FF5C00]"
                />
              </span>
              <p className="text-sm text-white/60">
                This store has no product yet, so there is nothing for shoppers
                to buy.
              </p>
              {canManage && (
                <Button
                  asChild
                  className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
                >
                  <Link href={`${base}/product`}>Add your product</Link>
                </Button>
              )}
              {canManage && (
                <div className="flex flex-wrap items-center gap-4">
                  <Link
                    href={`${base}/coupons`}
                    className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
                  >
                    Manage coupons &rarr;
                  </Link>
                  <Link
                    href={`${base}/blocked-phones`}
                    className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
                  >
                    Blocked phones &rarr;
                  </Link>
                </div>
              )}
            </div>
          )}
        </section>

        <section
          aria-labelledby="domains-heading"
          className="flex flex-col gap-4"
        >
          <h2
            id="domains-heading"
            className="text-sm font-medium tracking-wide text-white/40 uppercase"
          >
            Web addresses
          </h2>

          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {domains.map((domain) => (
              <li
                key={domain.id}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-white/80">
                    {domain.hostname}
                  </p>
                  <p className="text-xs text-white/40">
                    {domain.type === "SUBDOMAIN"
                      ? "Platform subdomain"
                      : "Custom domain"}
                    {domain.is_canonical && " · canonical"}
                  </p>
                </div>
                <span className="shrink-0 text-xs font-medium text-emerald-400">
                  {domain.status === "ACTIVE" ? "Active" : domain.status}
                </span>
              </li>
            ))}
          </ul>

          <Link
            href={`${base}/domains`}
            className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            Manage web addresses &rarr;
          </Link>
        </section>
      </div>

      <section aria-labelledby="tracking-heading" className="flex flex-col gap-4">
        <h2
          id="tracking-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          Conversion tracking
        </h2>

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#121212] px-4 py-4">
          <div>
            <p className="text-sm text-white/85">Meta Pixel and Conversions API</p>
            <p className="mt-0.5 text-xs text-white/45">
              Send page views and paid purchases for this store to Meta. Each
              store keeps its own Pixel and token.
            </p>
          </div>
          {canManage && canTrackConversions && (
            <Button
              asChild
              variant="outline"
              className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              <Link href={`${base}/integrations`}>Configure</Link>
            </Button>
          )}
          {canManage && !canTrackConversions && (
            <span className="shrink-0 text-xs text-white/40">
              Not included in your plan
            </span>
          )}
        </div>
      </section>

      <section aria-labelledby="courier-heading" className="flex flex-col gap-4">
        <h2
          id="courier-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          Courier booking
        </h2>

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#121212] px-4 py-4">
          <div>
            <p className="text-sm text-white/85">
              Steadfast, Pathao &amp; RedX
            </p>
            <p className="mt-0.5 text-xs text-white/45">
              Book consignments and track deliveries from the order screen. Each
              store keeps its own encrypted credentials for each courier.
            </p>
          </div>
          {canManage && (
            <Button
              asChild
              variant="outline"
              className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              <Link href={`${base}/courier`}>Configure</Link>
            </Button>
          )}
        </div>
      </section>
    </div>
  )
}

export default Page
