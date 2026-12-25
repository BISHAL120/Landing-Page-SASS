# Cloudflare setup

Cloudflare provides DNS, CDN/WAF and TLS for the VPS app, R2 for product media,
Queues for the events consumer, and Cloudflare for SaaS for merchant custom
domains. Neon is the database and is **not** proxied through Cloudflare.

Replace `bikry.store` and `<VPS_IP>` with the production zone and VPS IPv4
address below. The placeholder IP `203.0.113.10` is documentation-only.

## 1. DNS records

All records are in the `bikry.store` zone, proxied (orange cloud):

| Type | Name | Target | Proxy |
| --- | --- | --- | --- |
| A | `bikry.store` (apex) | `<VPS_IP>` | Proxied |
| A | `www` (`www.bikry.store`) | `<VPS_IP>` | Proxied |
| A | `*` (`*.bikry.store` storefront subdomains) | `<VPS_IP>` | Proxied |
| A | `cname` (`cname.bikry.store`, custom-domain fallback origin) | `<VPS_IP>` | Proxied |
| CNAME | `media` (`media.bikry.store`, R2 custom domain) | target shown by R2 → Settings → Custom Domains (Cloudflare creates this when connecting `bikry-media`) | Proxied |

Notes:

- The wildcard `*` is what serves store subdomains (`<store>.bikry.store`); the
  app resolves the store from the request `Host` in `proxy.ts`. Because the
  wildcard points at the VPS, `media.bikry.store` must have its own more
  specific CNAME (or be connected through R2's Custom Domains UI) so it routes
  to the `bikry-media` bucket instead of the app.
- `cname.bikry.store` is `DOMAIN_CNAME_TARGET`; merchant CNAMEs point at it and
  Cloudflare for SaaS uses it as the fallback origin for custom hostnames.
- Never proxied: Neon endpoints (`*.neon.tech`), payment provider callbacks
  are inbound and *are* proxied through the app host.
- An origin certificate is required; see TLS below. Do not use SSL/TLS mode
  **Flexible** — it sends plaintext between Cloudflare and the VPS and breaks
  cookies/redirects.

## 2. TLS: Full (strict)

Set the zone's **SSL/TLS → Overview** mode to **Full (strict)**.

Recommended (works with proxied wildcard DNS):

1. In Cloudflare **SSL/TLS → Origin Server**, create an Origin CA certificate
   covering `bikry.store` and `*.bikry.store`.
2. Place it on the VPS at `deploy/certs/origin.pem` and
   `deploy/certs/origin.key` (git-ignored; mounted read-only by Caddy).
3. `deploy/Caddyfile` already points `tls` at those files.

Alternative — Let's Encrypt automatic HTTPS: Caddy's built-in ACME cannot issue
a wildcard certificate over HTTP-01. Build Caddy with the Cloudflare DNS plugin
(`xcaddy build --with github.com/caddy-dns/cloudflare`) and use a **DNS-01**
challenge with a `Zone → DNS → Edit` API token:

```caddyfile
tls {$ACME_EMAIL:ops@bikry.store} {
    dns cloudflare {env.CLOUDFLARE_DNS_API_TOKEN}
}
```

Both options terminate TLS at Caddy, which proxies to `app:3000` over the
Compose network. The app sets `Strict-Transport-Security` already.

## 3. Cache rules

Cloudflare's default cache keys off file extensions, so HTML is not cached
unless a Cache Rule opts it in. Add these rules in **Rules → Cache Rules**, in
order (first match wins):

| Order | When | Action |
| --- | --- | --- |
| 1 | `http.request.uri.path` matches `/dashboard*`, `/billing*`, `/admin*`, `/account*`, `/auth*`, `/api/v1/webhooks*`, `/api/v1/internal/*` **or** `http.cookie` contains `bikry_session` | **Bypass cache** — never cache authenticated, dashboard, checkout/search or internal endpoints |
| 2 | `http.request.uri.path` matches `/checkout*` or `/order/*` | **Bypass cache** — checkout and order pages are per-shopper |
| 3 | `http.host` wildcard matches `*.bikry.store` (excluding `media.bikry.store`) and path not `/api/*`, `/checkout*`, `/order/*` | **Eligible for cache**, respect origin: storefront HTML carries `s-maxage=60, stale-while-revalidate=300` from `proxy.ts` |
| 4 | `http.request.uri.path` matches `/_next/static/*` (and favicon/public assets) | **Eligible for cache**, respect origin — Next marks hashed assets `max-age=31536000, immutable` |
| 5 | `http.host` equals `media.bikry.store` | **Eligible for cache**, respect origin — R2 objects are written with `public, max-age=31536000, immutable` |

If `NEXT_PUBLIC_MEDIA_BASE_URL` is the app route (`https://bikry.store/api/v1/media`)
instead of `https://media.bikry.store`, add `/api/v1/media/*` as its own
Eligible rule (respect origin). The media bypass in rule 3 only protects the
authenticated/dashboard paths, not `/api/v1/media/*`.

Do **not** enable "Cache Everything" globally, and never cache a response with
`Set-Cookie` or `Cache-Control: private, no-store`. The app's session handling
sets `private, no-store` on authenticated responses as a second line of defence,
but the bypass rules above are the primary guarantee that one merchant's page is
never served to another.

## 4. WAF and rate limiting

Enable the Cloudflare Managed Ruleset and OWASP Core Ruleset (WAF → Managed
rules). Add rate-limiting rules (WAF → Rate limiting rules):

| Path | Limit | Action |
| --- | --- | --- |
| `/api/v1/public/orders` | 20 requests / minute per IP | Block for 1 minute |
| `/api/v1/media/upload` | 30 requests / minute per IP | Managed challenge / block |
| `/api/v1/public/payments/test/*` | blocked in production (test gateway is off) | Block |
| `/auth/*` and `/login` | 30 requests / minute per IP | Managed challenge |

Do not put a WAF rule that blocks the payment providers' IPNs:
`/api/v1/webhooks/payments/*` and
`/api/v1/webhooks/platform-payments/*` must stay reachable from
SSLCommerz/UddoktaPay. Keep `/api/v1/internal/*` blocked at the edge if no
external scheduler calls it (the VPS cron calls it over the private network).

## 5. R2 media bucket and public domain

Create the bucket (the name must match `wrangler.jsonc`'s `MEDIA_BUCKET` and
R2's default in `.env.example`):

```bash
pnpm wrangler login
pnpm wrangler r2 bucket create bikry-media
pnpm wrangler r2 bucket create bikry-opennext-cache   # only if the Worker build is used
```

- **Public media domain:** connect `media.bikry.store` to `bikry-media` in R2 →
  Settings → Custom Domains (or add the CNAME row above). Set
  `NEXT_PUBLIC_MEDIA_BASE_URL=https://media.bikry.store`. The bucket is
  public-read; keys are unguessable UUIDs minted by the app.
- **VPS access (S3 API):** create an R2 API token with **Object Read & Write**
  scoped to `bikry-media`, and set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
  `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME=bikry-media` on the VPS. The app's
  media layer uses SigV4 over HTTPS when these are present; Cloudflare Worker
  runs can still use the `MEDIA_BUCKET` binding instead.
- **No CORS needed:** browsers upload to the app (`POST /api/v1/media/upload`),
  which validates permission, content type and quota, then writes R2. Images are
  read from the public media domain.
- The app writes `Cache-Control: public, max-age=31536000, immutable` on every
  object; keys include a UUID so objects are never overwritten.

## 6. Queues and the events consumer

Create the queue and dead-letter queue before deploying the consumer:

```bash
pnpm queue:create
# equivalent:
# pnpm wrangler queues create bikry-events
# pnpm wrangler queues create bikry-events-dlq
```

`workers/events-consumer/wrangler.jsonc` consumes `bikry-events`, batches up to
20 messages, retries 3 times, then sends to `bikry-events-dlq`. It posts each
claimed batch to `POST /api/v1/internal/events-consumer` on the app:

```bash
pnpm wrangler secret put MAINTENANCE_SECRET \
  -c workers/events-consumer/wrangler.jsonc
pnpm cf:deploy:consumer
```

`BIKRY_APP_URL` is a public var in that wrangler file
(`https://bikry.store`). `MAINTENANCE_SECRET` must match the app's value.

On the VPS deployment the app has no Cloudflare Queue binding: `deliverOutbox()`
consumes the outbox inline (and the maintenance cron is the backstop). The
events consumer stays useful if the app is also run through the OpenNext Worker
build; after a full VPS cutover it can be removed together with the root
`wrangler.jsonc` if desired (decision for Sir).

## 7. Cloudflare for SaaS (merchant custom domains)

1. Enable **SSL/TLS → Custom Hostnames** (Cloudflare for SaaS) on the zone.
2. Set the fallback origin to `cname.bikry.store`.
3. Create an API token scoped to **SSL and Certificates → Edit** and
   **Cloudflare for SaaS**, and set `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ZONE_ID`
   on the VPS.
4. Merchants publish `_bikry-challenge.<hostname>` TXT and a CNAME to
   `cname.bikry.store`; verification checks both over DNS-over-HTTPS, and the
   maintenance sweep creates the custom hostname and tracks certificate state.

Without the API token a custom domain is still verified and can be made
canonical, but no certificate is created (the sweep reports it skipped).
