# Taste

## Architecture
- Prefers per-tenant data isolation in multi-tenant SaaS (e.g., separate Neon project/branch per tenant for premium users, shared DB with tenant-id for free users) so each user's data is isolated. Confidence: 0.6
- Prefers managing subscriptions in-house (e.g., a cron job every ~10 minutes that disables dashboard access for expired subscriptions while keeping the store live) rather than using a third-party subscription management solution. Confidence: 0.6
- Prefers payments kept in a separate, provider-agnostic module supporting multiple gateways: user picks a provider on the frontend, the backend generates a payment link, and the purchase is completed/cancelled based on the payment result. Confidence: 0.6
- Prefers config-driven page rendering: store each landing page's config (sections, variants, and their content) in the database and render the UI from section/variant IDs at request time. Confidence: 0.6
- Prefers a store to be reachable via both its subdomain and a custom domain, with both serving the same landing page. Confidence: 0.6
