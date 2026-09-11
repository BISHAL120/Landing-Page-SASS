import type { MetadataRoute } from "next"

/**
 * Crawler rules for the app's own hostnames.
 *
 * Storefront hosts are deliberately not covered here: proxy.ts passes
 * `/robots.txt` through rather than rewriting it, so a merchant's domain is
 * served this file. Per-store rules are a follow-up — the point of allowing the
 * path through is that it no longer 404s and a per-host response can be added
 * without touching the routing again.
 */
function siteUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"
}

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl()

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // The dashboard is behind auth and its URLs are per-workspace, so there
        // is nothing here for a crawler but noise.
        disallow: ["/dashboard/", "/onboarding", "/storefront/"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  }
}
