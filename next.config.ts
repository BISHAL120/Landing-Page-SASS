import type { NextConfig } from "next"

/**
 * Baseline security headers.
 *
 * Applied to every response. A full Content-Security-Policy is deliberately
 * absent: the UI styles itself with inline `style` props in places, so a
 * policy strict enough to be worth having needs a nonce and an audit of those
 * first. These are the headers that need no such audit and close the cheap
 * attacks — clickjacking, MIME sniffing, leaked referrers — today.
 */
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  // Ignored over plain HTTP, so this is safe in local development and only
  // takes effect once the site is served over TLS.
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
]

const nextConfig: NextConfig = {
  // The VPS deployment runs the traced server bundle directly
  // (`node server.js`), which keeps the container image free of dev
  // dependencies and the pnpm store. OpenNext reads the same standalone
  // directory when building the Cloudflare Worker bundle.
  output: "standalone",
  async headers() {
    return [
      {
        source: "/:path*",
        headers: SECURITY_HEADERS,
      },
    ]
  },
  images: {
    // No remote patterns: storefront images are rendered with plain `<img>`
    // against the environment's own storage host (which differs per deployment,
    // so it cannot be a static pattern), and every `next/image` in the app
    // points at a file under /public.
    remotePatterns: [],
    // The optimizer is off because this app is deployed to Cloudflare Workers,
    // where Next's built-in image optimizer has no runtime to run on. It needs
    // either the Cloudflare Images binding (a separate paid product) or a custom
    // loader. Every image in the app is either a local asset or already a plain
    // `<img>`, so turning it off costs nothing but resizing.
    //
    // Setting this back to false is the first improvement to make once
    // Cloudflare Images is enabled - see plan/security-operations-delivery.md.
    unoptimized: true,
  },
}

export default nextConfig
