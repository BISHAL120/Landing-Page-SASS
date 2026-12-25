# Bikry

Bikry is a Bangladesh-focused SaaS for building and running high-converting
single-product storefronts.

- **Market:** Bangladesh only for now; UI is English (Bangla is a later
  decision).
- **Currency:** BDT only (৳), formatted with `en-BD`; billing and checkout
  reject non-BDT rows until the launch focus is expanded.
- **Payments:** UddoktaPay (bKash, Nagad, Rocket, bank) is the default provider;
  SSLCommerz (cards, bank, mobile banking) is the second BD rail.
- **Locale:** dates and times render in `Asia/Dhaka`; phone numbers accept
  `01XXXXXXXXX` and `+8801XXXXXXXXX` forms.

See `DEPLOYING.md` for deployment and `RUNBOOKS.md` for operations.

## Architecture (locked 2026-12-24/25)

- **App:** Next.js standalone on Sir's VPS (Docker + Caddy). No Supabase,
  no third-party auth service — authentication and authorization are fully
  in this backend (Argon2id, secure-cookie sessions, TOTP 2FA, RBAC).
- **Database:** Neon PostgreSQL. The shared Neon database is the control
  plane (auth, workspaces, billing, tenant routing, admin; standard tenants'
  data with RLS isolation). A paid/expensive-plan subscriber gets a new
  isolated Neon project/database for their business data; the shared
  database is always maintained and a downgrade never silently deletes a
  premium database.
- **Payments:** UddoktaPay (BDT) default for storefront orders and
  subscription billing; final status only from server-side verification.
  SSLCommerz is the second BD rail. COD with advance verification supported.
- **Couriers:** Steadfast integrated; Pathao/RedX behind the same interface
  (live API shapes unverified until merchant keys are provided).
- **Plan prices are placeholders** (Standard ৳2,900/mo, Premium ৳9,900/mo)
  until Sir sets finals — see the competitor pricing note in the project
  checklist (Sellsull ৳0/500/1,500, Nexirl ৳125–499).

### Pending owner decisions

- Final BDT plan prices and whether to add a free/cheap entry tier.
- Cloudflare keep-or-drop per service (R2 media, Queues/events Worker,
  custom-domain certificates, OpenNext Worker path) — the VPS-native
  alternatives are audited; nothing is ripped out or locked in until Sir
  decides. See `DEPLOYING.md` section 5.
- External fraud-check data source: only own-store risk signals are built
  (own order history, blocked phones, duplicate detection). Any external
  courier-history source needs Sir's decision; no scraping.
