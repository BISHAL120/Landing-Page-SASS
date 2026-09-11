import type { MetadataRoute } from "next"

/**
 * The public pages worth indexing.
 *
 * Only the app's own marketing surface: merchant storefronts live on their own
 * hostnames and are enumerated per host, not from here.
 */
function siteUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"
}

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl()

  return [
    { url: `${base}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/support`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/terms`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/privacy`, changeFrequency: "yearly", priority: 0.3 },
  ]
}
