import type { Metadata } from "next"
import { notFound, permanentRedirect, redirect } from "next/navigation"

import { StorefrontAnalytics } from "@/components/storefront/analytics-beacon"
import { StorefrontConsentBanner } from "@/components/storefront/consent-banner"
import { StorefrontMetaPixel } from "@/components/storefront/meta-pixel"
import { StorefrontWhatsAppButton } from "@/components/storefront/whatsapp-button"
import {
  StorefrontDataProvider,
  StorefrontThemeProvider,
} from "@/components/storefront/context"
import { StorefrontDocument } from "@/components/storefront/section-renderer"
import { currentStorefrontHost } from "@/lib/storefront/current-host"
import { registryHostnameFor, storefrontUrl } from "@/lib/storefront/host"
import { resolveStorefront } from "@/lib/storefront/resolve"
import { productImageUrl } from "@/lib/stores/images"

/**
 * The public storefront.
 *
 * Reached by a rewrite from proxy.ts, so the visitor's URL stays on the
 * subdomain or custom domain while this route renders. Only published content
 * exists here: `resolveStorefront` cannot return a draft.
 */

/** Absolute origin for this host, with the scheme it is actually served on. */
function originFor(host: string): string {
  const isLocal =
    host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1"

  return `${isLocal ? "http" : "https"}://${host}`
}

export async function generateMetadata(): Promise<Metadata> {
  const host = await currentStorefrontHost()
  const resolved = await resolveStorefront(host)

  if (!resolved) {
    // Nothing is being served, so nothing should be indexed. This is the same
    // case the page turns into a 404.
    return { title: "Store not found", robots: { index: false, follow: false } }
  }

  const { data } = resolved
  const title = data.settings.seoTitle || data.storeName
  const description = data.settings.seoDescription || data.settings.tagline
  const image = data.images.find((entry) => entry.isPrimary) ?? data.images[0]

  // One store can answer on its platform subdomain, a custom domain and the www
  // variant of either. Naming the canonical one stops search engines treating
  // them as separate sites with duplicated content.
  const canonicalHost = resolved.canonicalHostname || host
  const canonicalOrigin = originFor(canonicalHost)

  return {
    // `absolute` so the root layout's "%s - Bikry" template does not put
    // the platform's name on a merchant's own storefront.
    title: { absolute: title },
    description: description || undefined,
    // Only ever reached for a live, published store.
    robots: { index: true, follow: true },
    alternates: { canonical: canonicalOrigin },
    openGraph: {
      title,
      description: description || undefined,
      url: canonicalOrigin,
      type: "website",
      // Absolute, because a crawler has no page to resolve a relative path
      // against. Resolved against the store's own origin when no media host is
      // configured: `new URL` returns an absolute input unchanged, so a
      // deployment with `NEXT_PUBLIC_MEDIA_BASE_URL` set is unaffected - and one
      // without it no longer points the preview image at the platform's host, or
      // drops it entirely.
      images: image
        ? [new URL(productImageUrl(image.storagePath), canonicalOrigin).toString()]
        : undefined,
    },
  }
}

const Page = async ({ params }: { params: Promise<{ path?: string[] }> }) => {
  const { path } = await params
  const host = await currentStorefrontHost()
  const resolved = await resolveStorefront(host)

  if (!resolved) {
    // Also the case for a store that exists but has never been published, which
    // is why this is a 404 rather than an explanation: the page is genuinely not
    // there, and search engines should not keep it.
    notFound()
  }

  // Requirement 14.3 and decision 37.8: one canonical address per store. A
  // request on any other host that resolves to the same store is sent there
  // permanently, so a shopper and a crawler see one site rather than several.
  //
  // Compared in registry form, not raw: in development the request host is
  // `alpha.localhost` while the registry holds `alpha.bikry.store`, and
  // comparing the two directly would redirect every local request to production.
  //
  // `/api` and `/.well-known/` never reach this route - proxy.ts rewrites
  // neither - so the exclusions the decision asks for are structural rather than
  // a check that could be forgotten here. `STORE_CANONICAL_REDIRECTS=off`
  // switches the whole policy to serving both hosts, for a deployment that
  // would rather not redirect.
  if (
    process.env.STORE_CANONICAL_REDIRECTS !== "off" &&
    resolved.canonicalHostname &&
    registryHostnameFor(host) !== resolved.canonicalHostname
  ) {
    permanentRedirect(storefrontUrl(resolved.canonicalHostname))
  }

  // The order form is a section on this page rather than a route of its own, and
  // the section defaults used to point at `/checkout` - a path that was never a
  // page. Those links are stored on pages that are already published, so the
  // path is answered with a redirect to the form's anchor.
  //
  // Serving the page at this address instead would drop the shopper at the top
  // of a long landing page with no sign of the thing they clicked for, which
  // reads as a broken button. Any other path under a storefront host is still a
  // 404 rather than the landing page repeated at every address.
  if (path?.length === 1 && path[0] === "checkout") {
    redirect("/#checkout")
  }

  if (path && path.length > 0) {
    notFound()
  }

  return (
    <StorefrontThemeProvider>
      <StorefrontDataProvider data={resolved.data}>
        <main className="min-h-svh bg-[#0a0a0a] text-white">
          {/* Every reachable storefront path is the landing page, so the path is
              fixed rather than read from the router. */}
          <StorefrontAnalytics path="/" />
          {resolved.conversion.pixelId && (
            <StorefrontMetaPixel
              pixelId={resolved.conversion.pixelId}
              consentMode={resolved.conversion.consentMode}
            />
          )}
          {/* Only renders when the store is set to REQUIRED and no choice has
              been recorded. It sits above the page so a visitor can answer
              before the beacon or the Pixel decides whether to send. */}
          <StorefrontConsentBanner mode={resolved.consentMode} />
          <StorefrontDocument document={resolved.document} />
          <StorefrontWhatsAppButton />
        </main>
      </StorefrontDataProvider>
    </StorefrontThemeProvider>
  )
}

export default Page
