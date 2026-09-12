import { defineCloudflareConfig } from "@opennextjs/cloudflare"
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache"

/**
 * How the Next.js build is adapted for Cloudflare Workers.
 *
 * The R2 incremental cache is what makes `unstable_cache` real on Workers. The
 * storefront resolver is cached with it, and publishing, rollback and
 * unpublishing invalidate its tag - so without a cache configured here, every
 * one of those invalidation calls would be a no-op and every storefront request
 * would re-query the database. The bucket is named in wrangler.jsonc and has to
 * exist before the first deploy:
 *
 *   pnpm wrangler r2 bucket create launchlayer-opennext-cache
 */
export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
})
