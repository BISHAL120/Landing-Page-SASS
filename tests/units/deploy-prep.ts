/**
 * Phase E1: VPS/Cloudflare deployment preparation.
 *
 * Mixes two kinds of check and labels them explicitly:
 * - config validation and env completeness (grep against app/lib/workers/scripts)
 * - STATIC assertions over Dockerfile, docker-compose.yml, Caddyfile, docs and
 *   wrangler config. Docker is not available on this VM, so no image is built
 *   or run here; every deployment check is labelled `[static]` for that reason.
 *
 *   pnpm test:units
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { createChecker } from "../helpers/env.ts"
import {
  CONSUMER_REQUIRED_VARS,
  CACHE_BUCKET,
  MEDIA_BUCKET,
  REQUIRED_SECRETS,
  checkEnv,
  checkQueueWiring,
  checkWranglerConfig,
  parseJsonc,
  type WranglerConfig,
} from "../../lib/deploy/config.ts"

const { check, finish } = createChecker()

const ROOT = fileURLToPath(new URL("../../", import.meta.url))

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8")
}

function walk(dir: string, files: string[] = []): string[] {
  const absolute = join(ROOT, dir)
  if (!existsSync(absolute)) return files

  for (const entry of readdirSync(absolute)) {
    const path = join(absolute, entry)
    if (statSync(path).isDirectory()) {
      walk(join(dir, entry), files)
    } else if (/\.(ts|tsx|mjs|js)$/.test(entry)) {
      files.push(join(dir, entry))
    }
  }

  return files
}

function envKeysFromExample(): Map<string, string> {
  const keys = new Map<string, string>()
  for (const line of read(".env.example").split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (match) keys.set(match[1], match[2])
  }
  return keys
}

function codeEnvKeys(): Map<string, string[]> {
  const found = new Map<string, Set<string>>()
  const add = (key: string, file: string) => {
    const set = found.get(key) ?? new Set<string>()
    set.add(file)
    found.set(key, set)
  }

  for (const root of ["app", "lib", "workers", "scripts"]) {
    for (const file of walk(root)) {
      const text = read(file)

      for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
        add(match[1], file)
      }
      for (const match of text.matchAll(
        /process\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g
      )) {
        add(match[1], file)
      }

      if (text.includes("process.env[KEY_ENV]")) {
        for (const match of text.matchAll(
          /KEY_ENV\s*=\s*["']([A-Z][A-Z0-9_]*)["']/g
        )) {
          add(match[1], file)
        }
      }

      for (const match of text.matchAll(
        /requireEnv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g
      )) {
        add(match[1], file)
      }

      if (file.startsWith("workers/")) {
        for (const match of text.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) {
          add(match[1], file)
        }
      }

      // Some modules accept `env: NodeJS.ProcessEnv = process.env` as a
      // parameter (Neon provisioning/config). Collect those reads too.
      for (const match of text.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)) {
        add(match[1], file)
      }
    }
  }

  return new Map([...found].map(([key, files]) => [key, [...files]]))
}

function validAppEnv(): Record<string, string> {
  const key = Buffer.alloc(32, 7).toString("base64")
  return {
    DATABASE_URL:
      "postgresql://runtime:secret@ep-bikry-pooler.aws-ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
    DATABASE_URL_UNPOOLED:
      "postgresql://owner:secret@ep-bikry.aws-ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
    MAINTENANCE_SECRET: "maintenance-secret",
    CONVERSION_TOKEN_KEY: key,
    AUTH_TOTP_ENCRYPTION_KEY: key,
    TENANT_DB_ENCRYPTION_KEY: key,
    CLOUDFLARE_API_TOKEN: "cf-token",
    CLOUDFLARE_ZONE_ID: "zone-id",
    RESEND_API_KEY: "re_test",
    EMAIL_SENDER: "no-reply@bikry.store",
    NEXT_PUBLIC_SITE_URL: "https://bikry.store",
    NEXT_PUBLIC_MEDIA_BASE_URL: "https://media.bikry.store",
    ANALYTICS_HASH_SECRET: "a".repeat(64),
    NEON_REGION: "aws-ap-southeast-1",
    UDDOKTAPAY_BASE_URL: "https://pay.bikry.store",
    UDDOKTAPAY_API_KEY: "uddokta-key",
    SSLCOMMERZ_STORE_ID: "store-id",
    SSLCOMMERZ_STORE_PASSWORD: "store-password",
    SSLCOMMERZ_SANDBOX: "false",
    R2_ACCOUNT_ID: "account-id",
    R2_ACCESS_KEY_ID: "access-key",
    R2_SECRET_ACCESS_KEY: "secret-key",
    R2_BUCKET_NAME: "bikry-media",
    ALERT_WEBHOOK_URL: "https://alerts.example/hook",
    DOMAIN_CNAME_TARGET: "cname.bikry.store",
    NEON_API_KEY: "neon-key",
    NEON_ORG_ID: "org-id",
  }
}

function errorsOf(issues: { level: string; message: string }[]) {
  return issues.filter((issue) => issue.level === "error")
}

function main(): void {
  // -------------------------------------------------------------------------
  // Env completeness vs code
  // -------------------------------------------------------------------------
  const example = envKeysFromExample()
  const code = codeEnvKeys()
  const missingFromExample = [...code.keys()].filter((key) => !example.has(key))

  check(
    "every env var read in app/lib/workers/scripts appears in .env.example",
    missingFromExample.length === 0,
    missingFromExample.map((key) => `${key} (${code.get(key)!.join(", ")})`)
  )
  check(
    "env scan found a meaningful set of variables",
    code.size >= 30 && code.has("DATABASE_URL") && code.has("R2_ACCOUNT_ID"),
    code.size
  )
  console.log(
    `  note  ${code.size} env vars read in code; ${example.size} defined in .env.example`
  )

  check(
    ".env.example uses Bangladesh defaults (Neon region, platform domain, sandbox guard)",
    example.get("NEON_REGION") === "aws-ap-southeast-1" &&
      example.get("NEXT_PUBLIC_PLATFORM_DOMAIN") === "bikry.store" &&
      example.get("SSLCOMMERZ_SANDBOX") === "true",
    {
      region: example.get("NEON_REGION"),
      platform: example.get("NEXT_PUBLIC_PLATFORM_DOMAIN"),
      sandbox: example.get("SSLCOMMERZ_SANDBOX"),
    }
  )

  const supabasePattern = /(SUPABASE_[A-Z0-9_]+|NEXT_PUBLIC_SUPABASE[A-Z0-9_]*)/i
  const supabaseHits = [
    ".env.example",
    ...walk("app"),
    ...walk("lib"),
    ...walk("workers"),
    ...walk("scripts"),
  ].filter((file) => supabasePattern.test(read(file)))

  check(
    "no Supabase env references outside tests/ and supabase/ source",
    supabaseHits.length === 0,
    supabaseHits
  )

  check(
    "legacy Supabase scripts are gone and their package scripts removed",
    !existsSync(join(ROOT, "scripts/configure-auth-email.ts")) &&
      !existsSync(join(ROOT, "scripts/backfill-media-to-r2.ts")) &&
      !JSON.parse(read("package.json")).scripts["configure:email"] &&
      !JSON.parse(read("package.json")).scripts["media:backfill"]
  )

  check(
    "supabase/ is marked historical with the cutover decision recorded",
    existsSync(join(ROOT, "supabase/README.md")) &&
      /historical/i.test(read("supabase/README.md")) &&
      /Decision for Sir/i.test(read("supabase/README.md"))
  )

  const pkg = JSON.parse(read("package.json"))
  check(
    "@supabase/supabase-js is removed from dependencies and devDependencies",
    !pkg.dependencies["@supabase/supabase-js"] &&
      !pkg.devDependencies["@supabase/supabase-js"]
  )

  // -------------------------------------------------------------------------
  // Config validation
  // -------------------------------------------------------------------------
  check(
    "REQUIRED_SECRETS covers the runtime secrets",
    [
      "DATABASE_URL",
      "MAINTENANCE_SECRET",
      "CONVERSION_TOKEN_KEY",
      "AUTH_TOTP_ENCRYPTION_KEY",
      "TENANT_DB_ENCRYPTION_KEY",
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_ZONE_ID",
      "RESEND_API_KEY",
      "EMAIL_SENDER",
    ].every((key) => REQUIRED_SECRETS.app.includes(key)),
    REQUIRED_SECRETS.app
  )

  const baseEnv = validAppEnv()
  const baseIssues = checkEnv("app", baseEnv)
  check(
    "a complete environment produces no config errors",
    errorsOf(baseIssues).length === 0,
    errorsOf(baseIssues)
  )

  const missingRequired = REQUIRED_SECRETS.app.filter((key) => {
    const env = { ...baseEnv }
    delete env[key]
    return errorsOf(checkEnv("app", env)).some((issue) =>
      issue.message.includes(key)
    )
  })
  check(
    "every required secret missing produces a named error",
    missingRequired.length === REQUIRED_SECRETS.app.length,
    REQUIRED_SECRETS.app.filter((key) => !missingRequired.includes(key))
  )

  const badKeyEnv = { ...baseEnv, CONVERSION_TOKEN_KEY: "too-short" }
  check(
    "a 32-byte encryption key is validated",
    errorsOf(checkEnv("app", badKeyEnv)).some((issue) =>
      issue.message.includes("CONVERSION_TOKEN_KEY")
    )
  )

  const localSite = { ...baseEnv, NEXT_PUBLIC_SITE_URL: "http://localhost:3000" }
  const localMedia = {
    ...baseEnv,
    NEXT_PUBLIC_MEDIA_BASE_URL: "http://localhost:3000/api/v1/media",
  }
  check(
    "localhost site/media URLs are errors",
    errorsOf(checkEnv("app", localSite)).some((issue) =>
      issue.message.includes("NEXT_PUBLIC_SITE_URL")
    ) &&
      errorsOf(checkEnv("app", localMedia)).some((issue) =>
        issue.message.includes("NEXT_PUBLIC_MEDIA_BASE_URL")
      )
  )

  const partialR2 = {
    ...baseEnv,
    R2_ACCOUNT_ID: "",
    R2_ACCESS_KEY_ID: "",
    R2_SECRET_ACCESS_KEY: "",
  }
  check(
    "missing R2 S3 credentials warn (VPS media) and partial credentials error",
    !errorsOf(checkEnv("app", partialR2)).some((issue) =>
      issue.message.includes("R2_")
    ) &&
      checkEnv("app", partialR2).some(
        (issue) => issue.level === "warn" && issue.message.includes("R2_ACCOUNT_ID")
      ) &&
      errorsOf(
        checkEnv("app", { ...baseEnv, R2_SECRET_ACCESS_KEY: "" })
      ).some((issue) => issue.message.includes("partially set"))
  )

  const noPayments = {
    ...baseEnv,
    UDDOKTAPAY_BASE_URL: "",
    UDDOKTAPAY_API_KEY: "",
    SSLCOMMERZ_STORE_ID: "",
    SSLCOMMERZ_STORE_PASSWORD: "",
  }
  check(
    "no payment provider is a warning, not a hard failure",
    errorsOf(checkEnv("app", noPayments)).length === 0 &&
      checkEnv("app", noPayments).some(
        (issue) =>
          issue.level === "warn" && issue.message.includes("payment provider")
      )
  )

  const consumerOk = checkEnv("consumer", { MAINTENANCE_SECRET: "m" })
  check(
    "consumer env requires MAINTENANCE_SECRET only",
    errorsOf(consumerOk).length === 0 &&
      errorsOf(checkEnv("consumer", {})).some((issue) =>
        issue.message.includes("MAINTENANCE_SECRET")
      ),
    consumerOk
  )

  const wrangler = parseJsonc(read("wrangler.jsonc")) as WranglerConfig
  const consumer = parseJsonc(
    read("workers/events-consumer/wrangler.jsonc")
  ) as WranglerConfig

  check(
    "wrangler app config and queue wiring validate",
    errorsOf(checkWranglerConfig(wrangler)).length === 0 &&
      errorsOf(checkQueueWiring(wrangler, consumer)).length === 0,
    [
      ...errorsOf(checkWranglerConfig(wrangler)),
      ...errorsOf(checkQueueWiring(wrangler, consumer)),
    ]
  )

  const consumerQueues = consumer.queues?.consumers ?? []
  check(
    "events-consumer uses BIKRY_APP_URL + MAINTENANCE_SECRET and the bikry-events/DLQ names",
    CONSUMER_REQUIRED_VARS.every((key) => Boolean(consumer.vars?.[key])) &&
      consumerQueues.some(
        (entry) =>
          entry.queue === "bikry-events" &&
          entry.dead_letter_queue === "bikry-events-dlq"
      ) &&
      (wrangler.queues?.producers ?? []).some(
        (entry) => entry.queue === "bikry-events"
      ),
    { vars: consumer.vars, queues: consumerQueues }
  )

  const queueScript = JSON.parse(read("package.json")).scripts[
    "queue:create"
  ] as string
  check(
    "queue:create creates the producer queue and DLQ consumer use",
    queueScript.includes("wrangler queues create bikry-events") &&
      queueScript.includes("wrangler queues create bikry-events-dlq"),
    queueScript
  )

  const binding = (name: string) =>
    (wrangler.r2_buckets ?? []).find((bucket) => bucket.binding === name)
      ?.bucket_name
  check(
    "R2 bindings used by media/cache code name the right buckets",
    binding("MEDIA_BUCKET") === MEDIA_BUCKET &&
      binding("NEXT_INC_CACHE_R2_BUCKET") === CACHE_BUCKET &&
      binding("bikry_opennext_cache") === CACHE_BUCKET &&
      read("lib/media/r2.ts").includes("MEDIA_BUCKET") &&
      read("lib/media/r2.ts").includes("R2_BUCKET_NAME"),
    wrangler.r2_buckets
  )

  // -------------------------------------------------------------------------
  // Static deployment files (Docker is not available on this VM)
  // -------------------------------------------------------------------------
  const dockerfile = read("Dockerfile")
  const dockerignore = read(".dockerignore")
  const compose = read("docker-compose.yml")
  const caddyfile = read("deploy/Caddyfile")

  check(
    "[static] Dockerfile is multi-stage with pnpm, standalone output, non-root user, healthcheck",
    (dockerfile.match(/^FROM /gm) ?? []).length >= 4 &&
      dockerfile.includes("pnpm install --frozen-lockfile") &&
      dockerfile.includes(".next/standalone") &&
      dockerfile.includes("USER nextjs") &&
      /HEALTHCHECK[\s\S]*healthcheck\.mjs/.test(dockerfile) &&
      dockerfile.includes('CMD ["node", "server.js"]') &&
      dockerfile.includes("HOSTNAME=0.0.0.0") &&
      dockerfile.includes("PORT=3000")
  )

  check(
    "[static] Dockerfile and compose contain no secrets or Supabase references",
    !/(DATABASE_URL|MAINTENANCE_SECRET|CONVERSION_TOKEN_KEY|RESEND_API_KEY)=/.test(
      dockerfile
    ) &&
      !/SUPABASE/i.test(dockerfile) &&
      !/SUPABASE/i.test(compose) &&
      !/DATABASE_URL\s*=/.test(compose) &&
      !/MAINTENANCE_SECRET\s*=/.test(compose)
  )

  check(
    "[static] .dockerignore excludes env files, node_modules and build output",
    [".env", "node_modules", ".next", ".git"].every((needle) =>
      dockerignore.split("\n").includes(needle)
    ) &&
      dockerignore.includes("!.env.example")
  )

  check(
    "[static] next.config uses standalone output",
    /output:\s*["']standalone["']/.test(read("next.config.ts"))
  )

  check(
    "[static] compose runs app + maintenance cron + Caddy and has no local Postgres",
    /^\s{2}app:/m.test(compose) &&
      /^\s{2}maintenance-cron:/m.test(compose) &&
      /^\s{2}caddy:/m.test(compose) &&
      /env_file:\s*\n\s*-\s*\.env/.test(compose) &&
      !/^\s{2}(postgres|postgresql|db|database|neon):/im.test(compose) &&
      !/image:\s*.*(postgres|neon)/i.test(compose) &&
      compose.includes("stop_grace_period: 30s") &&
      compose.includes("init: true") &&
      compose.includes("condition: service_healthy") &&
      compose.includes('"80:80"') &&
      compose.includes('"443:443"')
  )

  check(
    "[static] Caddyfile proxies the domain + wildcard to the app with TLS and streaming",
    caddyfile.includes("*.bikry.store") &&
      caddyfile.includes("reverse_proxy app:3000") &&
      caddyfile.includes("flush_interval -1") &&
      caddyfile.includes("origin.pem") &&
      caddyfile.includes("origin.key") &&
      /Full \(strict\)/.test(caddyfile) &&
      /DNS-01/.test(caddyfile)
  )

  check(
    "[static] graceful shutdown uses SIGTERM + pool close",
    read("instrumentation.ts").includes("registerShutdownHandlers") &&
      read("lib/deploy/shutdown.ts").includes("SIGTERM") &&
      read("lib/deploy/shutdown.ts").includes("closePool") &&
      read("lib/deploy/shutdown.ts").includes("closeTenantPools")
  )

  check(
    "[static] healthcheck and maintenance cron scripts are present",
    existsSync(join(ROOT, "scripts/healthcheck.mjs")) &&
      read("scripts/healthcheck.mjs").includes("/api/v1/internal/health") &&
      read("scripts/healthcheck.mjs").includes("MAINTENANCE_SECRET") &&
      existsSync(join(ROOT, "scripts/maintenance-cron.mjs")) &&
      read("scripts/maintenance-cron.mjs").includes("/api/v1/internal/maintenance")
  )

  // -------------------------------------------------------------------------
  // Static documentation assertions
  // -------------------------------------------------------------------------
  const cloudflareDoc = read("docs/cloudflare-setup.md")
  check(
    "[static] docs/cloudflare-setup.md covers DNS table, WAF/cache rules, R2 media domain and queues",
    /\|\s*Type\s*\|\s*Name\s*\|\s*Target\s*\|\s*Proxy\s*\|/.test(cloudflareDoc) &&
      /bikry\.store/.test(cloudflareDoc) &&
      /\*\.bikry\.store/.test(cloudflareDoc) &&
      /Full \(strict\)|Full Strict/i.test(cloudflareDoc) &&
      /never cache/i.test(cloudflareDoc) &&
      /dashboard/i.test(cloudflareDoc) &&
      /checkout/i.test(cloudflareDoc) &&
      /media\.bikry\.store/.test(cloudflareDoc) &&
      /bikry-media/.test(cloudflareDoc) &&
      /wrangler queues create bikry-events/.test(cloudflareDoc) &&
      /bikry-events-dlq/.test(cloudflareDoc)
  )

  const deploying = read("DEPLOYING.md")
  check(
    "[static] DEPLOYING.md covers Neon, runtime role SQL, VPS, env table, admin grant, payments and rollback",
    /Neon/.test(deploying) &&
      /aws-ap-southeast-1/.test(deploying) &&
      /DATABASE_URL_UNPOOLED/.test(deploying) &&
      /create role/i.test(deploying) &&
      /grant usage on schema public/i.test(deploying) &&
      /db:migrate:neon/.test(deploying) &&
      /docker compose up/.test(deploying) &&
      /\|\s*Name\s*\|\s*Secret\?/i.test(deploying) &&
      /admin:grant/.test(deploying) &&
      /UddoktaPay/.test(deploying) &&
      /SSLCommerz/.test(deploying) &&
      /Resend/.test(deploying) &&
      /smoke/i.test(deploying) &&
      /rollback|roll back/i.test(deploying)
  )

  const runbooks = read("RUNBOOKS.md")
  check(
    "[static] RUNBOOKS.md covers Neon backup/PITR, restore drill, key rotation and premium failures",
    /Neon/.test(runbooks) &&
      /point-in-time|PITR/i.test(runbooks) &&
      /branch/i.test(runbooks) &&
      /restore/i.test(runbooks) &&
      /TENANT_DB_ENCRYPTION_KEY/.test(runbooks) &&
      /AUTH_TOTP_ENCRYPTION_KEY/.test(runbooks) &&
      /premium/i.test(runbooks) &&
      /project (cap|limit)/i.test(runbooks) &&
      !/SUPABASE_/i.test(runbooks)
  )

  finish("deploy-prep")
}

main()
