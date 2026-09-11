import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound } from "next/navigation"

import {
  StorefrontDataProvider,
  StorefrontThemeProvider,
} from "@/components/storefront/context"
import { StorefrontDocument } from "@/components/storefront/section-renderer"
import {
  STOREFRONT_HOST_HEADER,
  normalizeHost,
} from "@/lib/storefront/host"
import { resolveStorefront } from "@/lib/storefront/resolve"
import { productImageUrl } from "@/lib/stores/images"

/**
 * The public storefront.
 *
 * Reached by a rewrite from proxy.ts, so the visitor's URL stays on the
 * subdomain or custom domain while this route renders. Only published content
 * exists here: `resolveStorefront` cannot return a draft.
 */

async function currentHost(): Promise<string> {
  const requestHeaders = await headers()

  // Set by proxy.ts, which also clears any client-supplied value on the app's
  // own hosts. Falling back to `host` keeps the route working when it is
  // reached directly rather than through the rewrite.
  return normalizeHost(
    requestHeaders.get(STOREFRONT_HOST_HEADER) ??
      requestHeaders.get("host") ??
      ""
  )
}

/** Absolute origin for this host, with the scheme it is actually served on. */
function originFor(host: string): string {
  const isLocal =
    host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1"

  return `${isLocal ? "http" : "https"}://${host}`
}

export async function generateMetadata(): Promise<Metadata> {
  const host = await currentHost()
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

  return {
    // `absolute` so the root layout's "%s - LaunchLayer" template does not put
    // the platform's name on a merchant's own storefront.
    title: { absolute: title },
    description: description || undefined,
    // Only ever reached for a live, published store.
    robots: { index: true, follow: true },
    alternates: { canonical: originFor(canonicalHost) },
    openGraph: {
      title,
      description: description || undefined,
      url: originFor(canonicalHost),
      type: "website",
      // An absolute URL, not the stored object key: a bare key is not something
      // a crawler can resolve, so the preview image was always missing.
      images: image ? [productImageUrl(image.storagePath)] : undefined,
    },
  }
}

const Page = async ({ params }: { params: Promise<{ path?: string[] }> }) => {
  const { path } = await params
  const resolved = await resolveStorefront(await currentHost())

  if (!resolved) {
    // Also the case for a store that exists but has never been published, which
    // is why this is a 404 rather than an explanation: the page is genuinely not
    // there, and search engines should not keep it.
    notFound()
  }

  // Deep links arrive in a later phase (checkout, order status). Until those
  // routes exist, a path under a storefront host is a 404 rather than silently
  // rendering the landing page at every address.
  if (path && path.length > 0) {
    notFound()
  }

  return (
    <StorefrontThemeProvider>
      <StorefrontDataProvider data={resolved.data}>
        <main className="min-h-svh bg-[#0a0a0a] text-white">
          <StorefrontDocument document={resolved.document} />
        </main>
      </StorefrontDataProvider>
    </StorefrontThemeProvider>
  )
}

export default Page
