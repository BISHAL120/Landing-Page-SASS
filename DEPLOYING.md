# Deploying

The app runs on Cloudflare Workers through the OpenNext adapter. `pnpm cf:build`
compiles it, `pnpm cf:preview` runs the production bundle in the local Workers
runtime, and `pnpm cf:deploy` publishes it.

## What is already configured

| | |
|---|---|
| `wrangler.jsonc` | Worker name, bindings, public vars, the R2 cache and media buckets |
| `open-next.config.ts` | The R2 incremental cache that makes `unstable_cache` real on Workers |
| `next.config.ts` | `images.unoptimized` — Next's image optimizer has no runtime on Workers |

The public vars in `wrangler.jsonc` are safe to commit: they are shipped to every
browser by design. Secrets are not, and are set separately.

## Before the first deploy

**1. Authenticate.** Nothing below works without it.

```bash
pnpm wrangler login
```

**2. Create the two buckets.** The names must match `wrangler.jsonc`.

```bash
pnpm wrangler r2 bucket create bikry-opennext-cache
pnpm wrangler r2 bucket create bikry-media
```

Without the cache bucket the deploy fails. It backs the storefront's incremental
cache, so skipping it is not an option: publishing, rollback and unpublishing all
invalidate that cache, and with nowhere to store it those calls become no-ops
and every storefront request re-queries the database.

`bikry-media` holds product images. `MEDIA_BUCKET` is the only way in or out —
there is no R2 API token anywhere in this project, and none is needed: the
browser posts a file to `POST /api/v1/media/upload`, which checks permission and
both size limits and then writes it through the binding.

**Do not connect a custom domain to it on this zone.** `*.bikry.store/*` is a
Worker route, and a Worker route takes precedence over an R2 custom domain, so a
hostname under the wildcard (`media.bikry.store`) answers with the app's
storefront 404 instead of the object — measured, not assumed. Images are served
by the app's own route on the platform host instead (`NEXT_PUBLIC_MEDIA_BASE_URL`),
which reads them from the same bucket through the same binding.

**Add a Cache Rule for the media path**, and this becomes the caching the custom
domain would have given you:

| | |
|---|---|
| Rule | `https://bikry.store/api/v1/media/*` |
| Cache eligibility | Eligible for cache |
| Respect origin headers | On — the object carries `max-age=31536000, immutable` |

A cache hit is then answered at the edge without invoking the Worker, so an image
costs an invocation once and nothing after that. Without the rule every image is a
Worker request.

An R2 custom domain is worth revisiting only if the media host moves outside the
`*.bikry.store` wildcard — a second zone, or a hostname the route does not match.

**3. Set the secrets.** These never appear in `wrangler.jsonc`.

```bash
pnpm wrangler secret put SUPABASE_SERVICE_ROLE_KEY
pnpm wrangler secret put SSLCOMMERZ_STORE_ID
pnpm wrangler secret put SSLCOMMERZ_STORE_PASSWORD
pnpm wrangler secret put MAINTENANCE_SECRET
pnpm wrangler secret put CONVERSION_TOKEN_KEY
```

`CONVERSION_TOKEN_KEY` encrypts each store's Meta Conversions API token at rest.
It must decode to 32 bytes (`openssl rand -base64 32`), and it has to be set on
**both** Workers — the app, which stores the encrypted token, and the events
consumer, which reads it back to deliver a Purchase. Leave it unset and a store
that has configured tracking simply records its deliveries as failed, rather than
the storefront or the checkout breaking.

`SUPABASE_SERVICE_ROLE_KEY` is required: the checkout and the payment webhook
run as the service role and the app throws at request time without it.

`MAINTENANCE_SECRET` guards the scheduled sweeps. Leave it unset and that
endpoint refuses every caller — it is closed, not open — so set it and then call
it hourly from wherever you prefer:

```bash
curl -X POST https://<your domain>/api/v1/internal/maintenance \
  -H "Authorization: Bearer $MAINTENANCE_SECRET"
```

Hourly is plenty for the sweeps: the dashboard checks subscription expiry on
every request by itself, and `create_order` reclaims a slot held by an abandoned
cart at the moment one is actually in the way. It also rebuilds the daily
reporting projections over a trailing window, reconciles them against their
source, and applies the retention policy.

The one job that benefits from a shorter interval is outbox delivery — a
merchant's new-order email. The payment webhook dispatches inline as well, so
this is the backstop; 5–10 minutes is a good middle ground.

`ANALYTICS_HASH_SECRET` keys the HMAC behind the per-day visitor identity.
Without it the service role key is used as the fallback, which works but cannot
be rotated on its own. Generate one with `openssl rand -hex 32`.

`SSLCOMMERZ_*` are optional, and leaving them out keeps the shared sandbox
account from SSLCommerz's documentation. Set them before taking real money, and
set `SSLCOMMERZ_SANDBOX=false` in `wrangler.jsonc` at the same time — it is
deliberately the other way round so a misconfigured deploy tests rather than
charges.

They now cover **both** payment contexts: a shopper paying for a store order, and
a merchant paying for their subscription. The two use separate ledgers and
separate callbacks — `/api/v1/webhooks/payments/sslcommerz` for orders and
`/api/v1/webhooks/platform-payments/sslcommerz` for invoices — so a payment can
never be applied to the wrong one. Without these credentials a merchant sees
"Online payment is not available right now" and the operator's
record-an-offline-payment control is the fallback, rather than the billing page
breaking.

**4. Point the vars at production.** In `wrangler.jsonc`, `NEXT_PUBLIC_SITE_URL`
must be the domain the app is served on. It is what auth emails and payment
return URLs are built from, so a wrong value produces links that work locally
and nowhere else.

`NEXT_PUBLIC_MEDIA_BASE_URL` must be the media bucket's custom domain. A
localhost value there passes every other check and shows up as a storefront that
renders perfectly with every image broken, which is why the preflight refuses it.

`NEXT_PUBLIC_*` values are inlined into the client bundle at **build** time and
read from the environment at **run** time. Both have to be right, which is why
they are in `wrangler.jsonc` and not only in `.env`.

**5. Allow the auth redirect.** Supabase's hosted projects ignore
`supabase/config.toml` — the redirect allow-list lives in the dashboard, under
Authentication → URL Configuration. Add the production origin there or every
emailed link (verification, password reset, invitation) fails silently. See
`plan/security-operations-delivery.md`.

**6. DNS.** The storefront resolves store subdomains from the request host, so
`*.bikry.store` needs a wildcard record pointing at the Worker. A custom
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

## The events queue and its consumer

The outbox delivers through a Cloudflare Queue, and the consumer is a **second
Worker** (`workers/events-consumer`). It is separate because the worker entry
point OpenNext generates is overwritten on every build and exports no `queue()`
handler, so there is nowhere for a consumer to live in that bundle.

Create the queue before the first deploy — the app's producer binding in
`wrangler.jsonc` points at it:

```bash
pnpm queue:create          # bikry-events and bikry-events-dlq
```

Give the consumer its own copy of the secrets it needs. It reads the same
Supabase project, and `SUPABASE_SERVICE_ROLE_KEY` is the only way it can settle
the outbox rows it was handed:

```bash
pnpm wrangler secret put SUPABASE_SERVICE_ROLE_KEY \
  -c workers/events-consumer/wrangler.jsonc
pnpm wrangler secret put RESEND_API_KEY -c workers/events-consumer/wrangler.jsonc
pnpm wrangler secret put EMAIL_SENDER -c workers/events-consumer/wrangler.jsonc
pnpm wrangler secret put CONVERSION_TOKEN_KEY -c workers/events-consumer/wrangler.jsonc
```

Then deploy it — separately from the app, and whenever the shared code under
`lib/events/` changes:

```bash
pnpm cf:deploy:consumer
```

To exercise it locally, `pnpm cf:dev:consumer` runs it under `wrangler dev` with
Miniflare's queue emulation; plain `pnpm dev` has no queue binding and the
dispatcher delivers in-process instead, so both paths work.

## Monitoring

`POST /api/v1/internal/maintenance` and `GET /api/v1/internal/health` both take
`Authorization: Bearer $MAINTENANCE_SECRET`.

The health check returns `HEALTHY`, `DEGRADED`, `UNHEALTHY` or `UNKNOWN` for the
outbox, conversion delivery, reporting freshness, subscription enforcement, tenant
provisioning and domain verification. **A component it cannot read is `UNKNOWN`,
not healthy**, and an `UNKNOWN` anywhere keeps the overall status out of
`HEALTHY` — so a broken monitoring query cannot masquerade as a working platform.
`UNHEALTHY` answers **503**, so a probe that only checks the status code still
pages; `DEGRADED` and `UNKNOWN` answer 200 with the detail.

```bash
curl -s https://<your domain>/api/v1/internal/health \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq
```

Every line the app and the events consumer write is one JSON object carrying
`level`, `time`, `component`, and the correlation ids for the work
(`requestId`, `correlationId`, and `workspaceId`/`storeId`/`paymentId`/
`operationId` where they apply). Fields are redacted on the way out — tokens,
passwords, signatures, cookies and outbox/provider payloads never reach a log —
so a `workspaceId` is enough to follow a payment from the webhook through the
outbox to its conversion delivery.

Point a scheduler at the maintenance sweep (`5–10` minutes is a good interval)
and an uptime probe at the health check. There is no Cloudflare Cron Trigger in
`wrangler.jsonc`: a URL works from any scheduler.

The sweep also reconciles the **alert ledger**: a component that enters a bad
state opens an alert (once, not on every sweep) and resolves it when it recovers.
Set `ALERT_WEBHOOK_URL` to have those transitions posted somewhere — any endpoint
accepting `{ "text": ... }`. Leave it unset and nothing is dispatched, but
`/admin/alerts` keeps the history and an operator can acknowledge what is open.
`RUNBOOKS.md` is what to do about each kind of alert.

## Custom domains

A merchant can attach their own hostname to a store from the dashboard. They
prove ownership with a TXT record and routing with a CNAME, and verification
checks both over DNS-over-HTTPS.

Two things have to be true for that to actually serve traffic:

- `DOMAIN_CNAME_TARGET` (a Worker var in `wrangler.jsonc`) must be a hostname the
  Worker answers on. With Cloudflare for SaaS that is the custom-hostname
  fallback origin.
- The custom hostname and its certificate are created through the Cloudflare for
  SaaS API, which needs `CLOUDFLARE_API_TOKEN` (an API token scoped to *SSL and
  Certificates → Edit* and *Cloudflare for SaaS*, not the global API key) and
  `CLOUDFLARE_ZONE_ID`. Set both as Worker secrets:

  ```bash
  pnpm wrangler secret put CLOUDFLARE_API_TOKEN
  pnpm wrangler secret put CLOUDFLARE_ZONE_ID
  ```

  Adding a domain records a `domain_operations` row and performs nothing, so a
  provider outage cannot fail the merchant's action. The **maintenance sweep**
  drains that ledger: it creates the custom hostname, records the certificate
  state, and removes hostnames on request. With the credentials unset the sweep
  reports the requests as skipped — a verified domain still resolves in the
  registry and can be made canonical, it just will not complete a TLS handshake.

Once a domain is canonical, a request on any other host that resolves to the same
store is redirected to it with a **308** (decision 37.8). `/api` and
`/.well-known/` are never rewritten to the storefront route, so they are exempt
structurally rather than by a check. Set `STORE_CANONICAL_REDIRECTS=off` in
`wrangler.jsonc` to serve both hosts instead.

## Media storage

Product images live in the R2 bucket `bikry-media`, and the app is the only
writer: the browser posts a file to `POST /api/v1/media/upload`, which checks the
session, `store.manage`, the content type (against the file's own bytes, not only
the header), the plan's per-image ceiling and the workspace's remaining
allowance, then mints the key and writes through the `MEDIA_BUCKET` binding.

There is no R2 API token anywhere in this project and no bucket CORS rule to
configure — the binding is the credential. `NEXT_PUBLIC_MEDIA_BASE_URL` names the
host images are read from (the app's own media route, for the reason above), and
the Cache Rule below is what makes a stored image cost an edge hit rather than an
invocation.

`pnpm check:config` fails the deploy if either the bucket binding or that var is
missing or wrong, because both failures look like a working storefront with
broken pictures.

### The one-time move off Supabase Storage

Images used to live in a Supabase Storage bucket, and the last two migrations are
the halves of moving them: `20260926000001` adds the size column and rewrites the
quota, `20260926000002` deletes the old bucket and its objects. **They must not
run together**, and `supabase db push` would run them together — it applies every
pending migration in filename order. The order is:

```bash
# 1. the bucket
pnpm wrangler login
pnpm wrangler r2 bucket create bikry-media

# 2. the schema half, on its own, through the Management API
#    (scripts/… or the dashboard's SQL editor), then record it as applied
pnpm supabase migration repair --status applied 20260926000001

# 3. copy the objects, and record the size of each one
pnpm media:backfill

# 4. ship the application that reads and writes R2
pnpm cf:deploy

# 5. upload an image, check it on a storefront, then retire the old bucket.
#    The objects and the bucket itself have to go through the Storage API:
#    Supabase raises 42501 on a SQL delete from `storage.objects` or
#    `storage.buckets`, so that a bucket cannot be emptied by accident.
curl -X DELETE "$SUPABASE_URL/storage/v1/object/product-images" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"prefixes":["<workspace>/<store>/<file>", ...]}'
curl -X DELETE "$SUPABASE_URL/storage/v1/bucket/product-images" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"

# 6. the policies and the superseded function are the part SQL can do
pnpm db:push

# 7. the generated types still carry the dropped RPC
pnpm db:types:linked
```

Step 6 refuses to run while any referenced object has no recorded size, so getting
the order wrong aborts the migration rather than deleting the images it was
supposed to preserve. That guard is a check on the database's own bookkeeping, not
proof that the bytes arrived — nothing in Postgres can see the R2 bucket — so
`pnpm media:backfill` verifies every object it copies by hash before recording it.

Step 5 is the destructive one and it is deliberately manual: emptying a bucket is
not something a migration should be able to do, which is exactly why Supabase
guards it.

## Deploy

```bash
pnpm cf:deploy
```

`cf:deploy` runs `pnpm check:config` first and stops if the configuration is
incomplete — a self-reference binding pointing at another Worker, a queue the
consumer does not read, a missing secret, or a `NEXT_PUBLIC_SITE_URL` still on
localhost. Every one of those deploys successfully and then silently does
nothing, which is why the check sits in front of the build rather than in a note
here. `pnpm check:config:consumer` does the same for the events consumer.

The Worker is named **`bikry`** and its cache bucket **`bikry-opennext-cache`**.
If an earlier deploy created `launchlayer`, this is a **different Worker** — and
the service binding means the name and the self-reference have to agree. Verify
the new one, then delete the old Worker and its bucket, or both will answer for
the same routes.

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
curl -H 'Host: <store>.bikry.store' http://localhost:8787/
```

A storefront 404 on `*.localhost` through a production bundle is correct: the
`.localhost` translation is development-only, so a built Worker must be asked
for the real hostname.
