# Historical Supabase source (retained pending cutover decision)

This directory is **not** part of the runtime architecture. The app now runs on
a VPS Node server against Neon PostgreSQL, with Cloudflare for DNS/CDN/WAF,
R2 for media and Queues for outbox fan-out.

`supabase/migrations/` is kept because it remains the audited source that
`scripts/build-baseline.ts` replays into `db/migrations/0002_baseline.sql`
(with the documented Supabase-to-Postgres adaptations). `supabase/config.toml`
and `supabase/seed.sql` are historical local-stack files.

- Do not add new product migrations here. New schema changes go in
  `db/migrations/NNNN_*.sql` and are applied with `pnpm db:migrate:neon`.
- `configure-auth-email.ts` and `backfill-media-to-r2.ts` were removed in
  Phase E1: auth email is application-owned (Resend env vars) and the
  Supabase Storage cutover is complete.
- `@supabase/supabase-js` was removed in Phase E2. The isolation suites now run
  locally on PGlite via `pnpm test:isolation:neon` (`tests/isolation-neon/`),
  and the preserved legacy suites under `tests/isolation/` exit through
  `tests/helpers/env.ts` (`tests/isolation/README-neon.md`).

**Decision for Sir:** cut over fully (delete `supabase/` and the preserved
legacy test files) now that Phase E2 has replaced the isolation suites. Until
then this directory stays read-only source and is never imported by runtime
code.
