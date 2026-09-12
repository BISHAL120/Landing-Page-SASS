# Deploying

The app runs on Cloudflare Workers through the OpenNext adapter. `pnpm cf:build`
compiles it, `pnpm cf:preview` runs the production bundle in the local Workers
runtime, and `pnpm deploy` publishes it.

## What is already configured

| | |
|---|---|
| `wrangler.jsonc` | Worker name, bindings, public vars, R2 cache bucket |
| `open-next.config.ts` | The R2 incremental cache that makes `unstable_cache` real on Workers |
| `next.config.ts` | `images.unoptimized` — Next's image optimizer has no runtime on Workers |

The public vars in `wrangler.jsonc` are safe to commit: they are shipped to every
browser by design. Secrets are not, and are set separately.

## Before the first deploy

**1. Authenticate.** Nothing below works without it.

```bash
pnpm wrangler login
```

**2. Create the cache bucket.** The name must match `wrangler.jsonc`.

```bash
pnpm wrangler r2 bucket create launchlayer-opennext-cache
```

Without it the deploy fails. It backs the storefront's incremental cache, so
skipping it is not an option: publishing, rollback and unpublishing all
invalidate that cache, and with nowhere to store it those calls become no-ops
and every storefront request re-queries the database.

**3. Set the secrets.** These never appear in `wrangler.jsonc`.

```bash
pnpm wrangler secret put SUPABASE_SERVICE_ROLE_KEY
pnpm wrangler secret put SSLCOMMERZ_STORE_ID
pnpm wrangler secret put SSLCOMMERZ_STORE_PASSWORD
pnpm wrangler secret put MAINTENANCE_SECRET
```

`SUPABASE_SERVICE_ROLE_KEY` is required: the checkout and the payment webhook
run as the service role and the app throws at request time without it.

`MAINTENANCE_SECRET` guards the two scheduled sweeps. Leave it unset and that
endpoint refuses every caller — it is closed, not open — so set it and then call
it hourly from wherever you prefer:

```bash
curl -X POST https://<your domain>/api/v1/internal/maintenance \
  -H "Authorization: Bearer $MAINTENANCE_SECRET"
```

Hourly is plenty. Neither job is urgent: the dashboard checks subscription expiry
on every request by itself, and `create_order` reclaims a slot held by an
abandoned cart at the moment one is actually in the way. The schedule exists so
the stored state agrees with what the app believes.

`SSLCOMMERZ_*` are optional, and leaving them out keeps the shared sandbox
account from SSLCommerz's documentation. Set them before taking real money, and
set `SSLCOMMERZ_SANDBOX=false` in `wrangler.jsonc` at the same time — it is
deliberately the other way round so a misconfigured deploy tests rather than
charges.

**4. Point the vars at production.** In `wrangler.jsonc`, `NEXT_PUBLIC_SITE_URL`
must be the domain the app is served on. It is what auth emails and payment
return URLs are built from, so a wrong value produces links that work locally
and nowhere else.

`NEXT_PUBLIC_*` values are inlined into the client bundle at **build** time and
read from the environment at **run** time. Both have to be right, which is why
they are in `wrangler.jsonc` and not only in `.env`.

**5. Allow the auth redirect.** Supabase's hosted projects ignore
`supabase/config.toml` — the redirect allow-list lives in the dashboard, under
Authentication → URL Configuration. Add the production origin there or every
emailed link (verification, password reset, invitation) fails silently. See
`plan/security-operations-delivery.md`.

**6. DNS.** The storefront resolves store subdomains from the request host, so
`*.launchlayer.store` needs a wildcard record pointing at the Worker. A custom
domain per store is a later phase.

**7. Enable caching for the storefront.** This is the step that decides whether
the app renders once a minute per store or once per visitor, and nothing works
without it.

`proxy.ts` sends storefront responses with:

```
Cache-Control: public, s-maxage=60, stale-while-revalidate=300
```

Cloudflare ignores that for HTML by default — its default cache rule keys off
file extensions, which covers images, CSS and JS but not pages. The header is a
permission slip, not the caching.

Add a **Cache Rule** (Rules → Cache Rules) matching the storefront hostnames
with cache eligibility set to *Eligible for cache*. Then a storefront response
is served from the edge for 60 seconds, refreshed in the background for the five
minutes after that, and rendered fresh beyond it.

**Scope it to storefront hosts only.** `*.<platform domain>` is the pattern.
Caching the dashboard or the API would serve one merchant's data to another, and
those URLs are behind a session for exactly that reason.

## Deploy

```bash
pnpm deploy
```

## One caveat worth knowing

OpenNext reports that **Node.js middleware support is experimental**, and this
app uses it: `proxy.ts` does the storefront host rewrite and refreshes Supabase
sessions. Next.js 16 makes Proxy Node-only and removed the option to choose the
edge runtime, so there is no alternative on this adapter version.

Verified working in the Workers runtime locally (storefront rendering, host
routing, the redirect at `/checkout`, the order API, security headers), but it
is the part of this deployment with the least support behind it. If middleware
misbehaves in production, that is where to look first.

## Checking a deployment

```bash
pnpm cf:preview                      # production bundle, local Workers runtime
curl -H 'Host: <store>.launchlayer.store' http://localhost:8787/
```

A storefront 404 on `*.localhost` through a production bundle is correct: the
`.localhost` translation is development-only, so a built Worker must be asked
for the real hostname.
