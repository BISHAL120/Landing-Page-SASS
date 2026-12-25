/**
 * Shared browser E2E rig for Bikry.
 *
 * Boots an in-memory PGlite database, applies db/migrations and seeds the demo
 * workspace/store/product/page plus demo, onboarding and operator accounts,
 * serves it over TCP through @electric-sql/pglite-socket, runs the production
 * standalone build against it, and launches Playwright Chromium.
 *
 * Used by both scripts/screenshots.ts and tests/e2e/flows-visitor-auth.ts so
 * the screenshot rig and the E2E flow suite exercise the same environment.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { request as httpRequest } from "node:http"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
import {
  chromium,
  type Browser,
  type BrowserContext,
} from "playwright"

import { hashPassword } from "../../lib/auth/passwords.ts"
import { hashInvitationToken } from "../../lib/auth/invitation-token.ts"
import { createPgSessionStore, createSession } from "../../lib/auth/sessions.ts"
import { hashToken } from "../../lib/auth/tokens.ts"
import { createStarterDocument } from "../../lib/sections/starter.ts"

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
export const DEMO_EMAIL = "demo@bikry.store"
export const NEW_EMAIL = "new@bikry.store"
export const ADMIN_EMAIL = "admin@bikry.store"
export const DEMO_PASSWORD = "BikryDemo123!"
export const WORKSPACE_SLUG = "dhaka-threads"
export const STOREFRONT_SUBDOMAIN = "sonic-one"
export const STOREFRONT_HOST = `${STOREFRONT_SUBDOMAIN}.bikry.store`

/**
 * Test-only AES key for TOTP secret encryption. Not a production secret: the
 * E2E rig passes it to its own standalone server so enrolment/challenge flows
 * can run without reading a real key from the environment.
 */
export const TEST_TOTP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64")

export type SeedResult = {
  demoUserId: string
  newUserId: string
  adminUserId: string
  workspaceId: string
  storeId: string
  storeHost: string
  sessions: { demo: string; new: string; admin: string }
}

export function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("Could not allocate a TCP port."))
        return
      }
      const port = address.port
      server.close(() => resolvePort(port))
    })
  })
}

export async function applyMigrations(db: PGlite): Promise<void> {
  const dir = join(ROOT, "db/migrations")
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8")
    await db.exec("begin")
    try {
      await db.exec(sql)
      await db.exec("commit")
    } catch (error) {
      await db.exec("rollback").catch(() => {})
      throw new Error(
        `apply ${file}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  await db.exec(`
    create table if not exists public.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now(),
      checksum text not null
    );
  `)
  for (const file of files) {
    await db.query(
      `insert into public.schema_migrations (name, checksum)
       values ($1, $2) on conflict (name) do nothing`,
      [file, `screenshots:${file}`],
    )
  }
}

export async function withActor<T>(
  db: PGlite,
  claims: {
    actor: "user" | "service"
    userId?: string
    workspaceId?: string
  },
  run: () => Promise<T>,
): Promise<T> {
  await db.exec("begin")
  try {
    await db.query("select set_config($1, $2, true)", ["app.actor", claims.actor])
    if (claims.userId) {
      await db.query("select set_config($1, $2, true)", [
        "app.user_id",
        claims.userId,
      ])
    }
    if (claims.workspaceId) {
      await db.query("select set_config($1, $2, true)", [
        "app.workspace_id",
        claims.workspaceId,
      ])
    }
    const result = await run()
    await db.exec("commit")
    return result
  } catch (error) {
    await db.exec("rollback").catch(() => {})
    throw error
  }
}

export async function seedDatabase(
  db: PGlite,
  prefix = "[screenshots]",
): Promise<SeedResult> {
  const rows = async <T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> => (await db.query<T>(sql, params)).rows

  const passwordHash = await hashPassword(DEMO_PASSWORD)

  async function createUser(
    email: string,
    fullName: string,
    isPlatformAdmin = false,
  ): Promise<string> {
    const created = await rows<{ id: string }>(
      `insert into public.auth_users
         (email, password_hash, email_verified_at, is_platform_admin)
       values ($1, $2, now(), $3)
       returning id::text as id`,
      [email, passwordHash, isPlatformAdmin],
    )
    const id = created[0]!.id

    await rows(
      `insert into public.profiles (id, email, full_name)
       values ($1, $2, $3)
       on conflict do nothing`,
      [id, email, fullName],
    )

    if (isPlatformAdmin) {
      await rows(
        `insert into public.platform_admins (user_id, email, note)
         values ($1, $2, 'screenshot rig operator')
         on conflict do nothing`,
        [id, email],
      )
    }

    return id
  }

  const asUser = <T>(userId: string, run: () => Promise<T>): Promise<T> =>
    withActor(db, { actor: "user", userId }, run)

  const demoUserId = await createUser(DEMO_EMAIL, "Nusrat Jahan")
  const newUserId = await createUser(NEW_EMAIL, "Tanvir Hasan")
  const adminUserId = await createUser(ADMIN_EMAIL, "Bikry Operator", true)

  const workspace = await asUser(demoUserId, async () => {
    const created = await rows<{ id: string; slug: string }>(
      `select * from public.create_workspace($1, $2, $3, $4::public.plan_interval)`,
      ["Dhaka Threads", WORKSPACE_SLUG, "STANDARD", "MONTHLY"],
    )
    return created[0]!
  })

  const store = await asUser(demoUserId, async () => {
    const created = await rows<{ id: string; subdomain: string }>(
      `select * from public.create_store($1, $2, $3, $4, $5, $6, $7)`,
      [
        workspace.id,
        "Sonic One",
        STOREFRONT_SUBDOMAIN,
        "BDT",
        "en",
        "Asia/Dhaka",
        null,
      ],
    )
    return created[0]!
  })

  const productId = await asUser(demoUserId, async () => {
    const data = {
      title: "Sonic One Noise Cancelling Headphones",
      summary: "Quiet on demand. Built for Dhaka commutes and long workdays.",
      description:
        "Active noise cancelling, a 40-hour battery and memory-foam cushions. Ships from Dhaka in 2–3 days.",
      sku: "SONIC-ONE",
      price_minor: 290000,
      compare_at_price_minor: 350000,
      cost_per_item_minor: 150000,
      availability: "AVAILABLE",
      track_inventory: true,
      stock_quantity: 24,
      low_stock_threshold: 5,
      allow_backorder: false,
      requires_shipping: true,
      weight_grams: 450,
      taxable: true,
      meta_title: "Sonic One Noise Cancelling Headphones",
      meta_description:
        "Active noise cancelling headphones with a 40-hour battery. Delivered across Bangladesh.",
    }
    const images = [
      {
        storage_path: `${workspace.id}/${store.id}/${randomUUID()}.png`,
        alt_text: "Sonic One noise cancelling headphones",
        byte_size: 180000,
      },
    ]
    const created = await rows<{ id: string }>(
      `select public.save_product($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb) as id`,
      [
        workspace.id,
        store.id,
        JSON.stringify(data),
        JSON.stringify([]),
        JSON.stringify([]),
        JSON.stringify(images),
      ],
    )
    return created[0]!.id
  })

  const document = createStarterDocument()
  for (const section of document.sections) {
    if (section.instanceId === "starter-hero") {
      Object.assign(section.props, {
        eyebrow: "Sonic One",
        heading: "Noise Cancelling Headphones",
        subheading:
          "Immerse yourself in pure sound. Built for focus, comfort and the Dhaka commute.",
        primaryCtaLabel: "Buy now",
        primaryCtaHref: "#checkout",
        imageStoragePath: "",
        imageAlt: "",
      })
    }
    if (section.instanceId === "starter-product") {
      Object.assign(section.props, {
        heading: "",
        ctaLabel: "Buy now",
        ctaHref: "#checkout",
      })
    }
    if (section.instanceId === "starter-features") {
      Object.assign(section.props, {
        heading: "Built for everyday listening",
        subheading: "The details that matter on a crowded bus or a long shift.",
      })
    }
    if (section.instanceId === "starter-testimonials") {
      Object.assign(section.props, {
        heading: "What early customers say",
      })
    }
  }

  const revision = await asUser(demoUserId, async () => {
    const created = await rows<{ revision: number }>(
      `select public.save_page_draft($1, $2, $3::jsonb, 0, 1) as revision`,
      [workspace.id, store.id, JSON.stringify(document)],
    )
    return created[0]!.revision
  })

  await asUser(demoUserId, async () => {
    await rows(`select * from public.publish_page($1, $2, $3)`, [
      workspace.id,
      store.id,
      revision,
    ])
  })

  await rows(
    `update public.store_settings
        set tagline = $2,
            description = $3,
            contact_email = $4,
            seo_title = $5,
            seo_description = $6
      where store_id = $1`,
    [
      store.id,
      "Quiet sound for loud cities",
      "Bangladesh-focused audio store — delivered across 64 districts.",
      "hello@sonicone.bd",
      "Sonic One Noise Cancelling Headphones",
      "Active noise cancelling headphones with a 40-hour battery, delivered across Bangladesh.",
    ],
  )

  // The operator console requires a verified second factor. A verified factor
  // older than the session puts the seeded operator session at aal2 without
  // needing to solve a TOTP challenge for a screenshot.
  await rows(
    `insert into public.auth_totp_factors (user_id, secret_encrypted, verified_at)
     values ($1, 'v1:screenshot-rig-factor', now() - interval '1 hour')`,
    [adminUserId],
  )

  async function mintToken(userId: string): Promise<string> {
    return withActor(db, { actor: "service" }, async () => {
      const client = {
        async query(text: string, params: unknown[] = []) {
          const result = await db.query(text, params)
          return { rows: result.rows as unknown[] }
        },
      }
      const created = await createSession(createPgSessionStore(client), {
        userId,
      })
      return created.token
    })
  }

  const demo = await mintToken(demoUserId)
  const fresh = await mintToken(newUserId)
  const admin = await mintToken(adminUserId)

  console.log(
    `${prefix} seeded workspace=${workspace.slug} store=${store.subdomain} product=${productId}`,
  )

  return {
    demoUserId,
    newUserId,
    adminUserId,
    workspaceId: workspace.id,
    storeId: store.id,
    storeHost: STOREFRONT_HOST,
    sessions: { demo, new: fresh, admin },
  }
}

/** Remembers the origin baked into the last build so --skip-build can reuse it. */
const BAKED_SITE_URL_FILE = join(ROOT, ".next/e2e-site-url")

export function buildProduction(
  prefix = "[screenshots]",
  siteUrl = "http://localhost:3000"
): void {
  console.log(
    `${prefix} building production standalone bundle for ${siteUrl}…`
  )
  const result = spawnSyncBuild(
    [join(ROOT, "node_modules/next/dist/bin/next"), "build"],
    siteUrl
  )
  if (result !== 0) {
    throw new Error(`next build failed with exit code ${result}`)
  }
  writeFileSync(BAKED_SITE_URL_FILE, `${siteUrl}\n`)
}

function readBakedSiteUrl(): { port: number; baseUrl: string } | null {
  if (!existsSync(BAKED_SITE_URL_FILE)) {
    return null
  }
  try {
    const parsed = new URL(readFileSync(BAKED_SITE_URL_FILE, "utf8").trim())
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null
    }
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === "https:"
        ? 443
        : 80
    return Number.isInteger(port) && port > 0
      ? { port, baseUrl: parsed.origin }
      : null
  } catch {
    return null
  }
}

function spawnSyncBuild(args: string[], siteUrl: string): number {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      // These are inlined into server and client bundles at build time, so the
      // rig has to bake in the origin it will actually serve on.
      NEXT_PUBLIC_SITE_URL: siteUrl,
      NEXT_PUBLIC_PLATFORM_DOMAIN: "bikry.store",
      DATABASE_URL: "",
      NEXT_PUBLIC_MEDIA_BASE_URL: "",
    },
  })
  return result.status ?? 1
}

export function prepareStandalone(): void {
  const standalone = join(ROOT, ".next/standalone")
  if (!existsSync(join(standalone, "server.js"))) {
    throw new Error("Standalone server.js is missing. Run without --skip-build.")
  }

  cpSync(join(ROOT, ".next/static"), join(standalone, ".next/static"), {
    recursive: true,
  })
  cpSync(join(ROOT, "public"), join(standalone, "public"), {
    recursive: true,
  })
}

export async function waitForServer(
  url: string,
  child: ChildProcess,
  timeoutMs = 90_000,
): Promise<void> {
  const started = Date.now()
  let exited = false
  let exitInfo = ""
  child.once("exit", (code, signal) => {
    exited = true
    exitInfo = `code=${code ?? "null"} signal=${signal ?? "null"}`
  })

  while (Date.now() - started < timeoutMs) {
    if (exited) {
      throw new Error(`Next server exited early (${exitInfo}).`)
    }
    try {
      const response = await fetch(url, { redirect: "manual" })
      if (response.status < 500) {
        return
      }
    } catch {
      // not listening yet
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
  }

  throw new Error(`Timed out waiting for ${url}`)
}

function warmStorefrontRequest(port: number): Promise<number> {
  return new Promise((resolveStatus) => {
    const request = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: "/",
        method: "GET",
        headers: { Host: `${STOREFRONT_HOST}:${port}` },
      },
      (response) => {
        response.resume()
        resolveStatus(response.statusCode ?? 0)
      },
    )
    request.on("error", () => resolveStatus(0))
    request.setTimeout(10_000, () => {
      request.destroy()
      resolveStatus(0)
    })
    request.end()
  })
}

export async function warmStorefront(
  port: number,
  prefix = "[screenshots]",
): Promise<void> {
  const started = Date.now()
  let attempts = 0

  while (Date.now() - started < 75_000) {
    attempts += 1
    const status = await warmStorefrontRequest(port)
    if (status === 200) {
      console.log(`${prefix} storefront warm-up ok after ${attempts} attempt(s)`)
      return
    }
    if (attempts === 1 || attempts % 10 === 0) {
      console.log(
        `${prefix} storefront warm-up returned ${status}; retrying…`,
      )
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 750))
  }

  console.warn(`${prefix} storefront warm-up did not reach 200 in time`)
}

export function resolveChromiumExecutable(): string | undefined {
  const expected = chromium.executablePath()
  if (existsSync(expected)) {
    return expected
  }

  // The dev dependency can be newer than the cached browser revision on this
  // VM; the previous cached Chromium speaks the same protocol.
  const cacheDir = join(homedir(), ".cache/ms-playwright")
  if (!existsSync(cacheDir)) {
    return undefined
  }
  const candidates = readdirSync(cacheDir)
    .filter((name) => name.startsWith("chromium-"))
    .sort()
    .reverse()
    .flatMap((name) => [
      join(cacheDir, name, "chrome-linux64/chrome"),
      join(cacheDir, name, "chrome-linux/chrome"),
    ])
    .filter((path) => existsSync(path))

  return candidates[0]
}

export type Rig = {
  db: PGlite
  seed: SeedResult
  dbPort: number
  appPort: number
  baseUrl: string
  storefrontHost: string
  storefrontUrl: string
  server: ChildProcess
  browser: Browser
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]>
  openContext(options?: {
    viewport?: { width: number; height: number }
  }): Promise<BrowserContext>
  stop(): Promise<void>
}

export type BootRigOptions = {
  skipBuild?: boolean
  debug?: boolean
  prefix?: string
  extraEnv?: Record<string, string>
}

export async function bootRig(options: BootRigOptions = {}): Promise<Rig> {
  const prefix = options.prefix ?? "[e2e]"
  const debug = options.debug === true

  // Build the production bundle before allocating the in-memory database. The
  // Next build is the heaviest memory phase and PGlite keeps several hundred
  // MB resident, so on a constrained host they must not overlap. The app port
  // is chosen first so NEXT_PUBLIC_SITE_URL (inlined at build time) matches the
  // origin the standalone server will actually run on.
  let appPort: number
  let baseUrl: string
  if (options.skipBuild) {
    const baked = readBakedSiteUrl()
    if (baked) {
      appPort = baked.port
      baseUrl = baked.baseUrl
    } else {
      appPort = await freePort()
      baseUrl = `http://localhost:${appPort}`
    }
  } else {
    appPort = await freePort()
    baseUrl = `http://localhost:${appPort}`
    buildProduction(prefix, baseUrl)
  }
  prepareStandalone()

  let database: PGlite | null = null
  let socketServer: PGLiteSocketServer | null = null
  let server: ChildProcess | null = null
  let browser: Browser | null = null
  let stopped = false

  async function stop(): Promise<void> {
    if (stopped) {
      return
    }
    stopped = true

    if (browser) {
      await browser.close().catch(() => {})
    }
    if (server) {
      const child = server
      child.kill("SIGTERM")
      await new Promise<void>((resolveStop) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL")
          resolveStop()
        }, 4000)
        child.once("exit", () => {
          clearTimeout(timer)
          resolveStop()
        })
      })
    }
    if (socketServer) {
      await socketServer.stop().catch(() => {})
    }
    if (database) {
      await database.close().catch(() => {})
    }
  }

  try {
    const db = await PGlite.create()
    database = db
    await applyMigrations(db)
    const seed = await seedDatabase(db, prefix)

    const dbPort = await freePort()
    const pgliteServer = new PGLiteSocketServer({
      db,
      host: "127.0.0.1",
      port: dbPort,
      maxConnections: 24,
      debug,
    })
    socketServer = pgliteServer
    await pgliteServer.start()
    console.log(`${prefix} PGlite socket server on 127.0.0.1:${dbPort}`)

    const storefrontUrl = `http://${STOREFRONT_HOST}:${appPort}/`

    server = spawn(process.execPath, ["server.js"], {
      cwd: join(ROOT, ".next/standalone"),
      env: {
        ...process.env,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        HOSTNAME: "0.0.0.0",
        PORT: String(appPort),
        DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres`,
        NEXT_PUBLIC_SITE_URL: baseUrl,
        NEXT_PUBLIC_PLATFORM_DOMAIN: "bikry.store",
        NEXT_PUBLIC_MEDIA_BASE_URL: "",
        STORE_CANONICAL_REDIRECTS: "off",
        ...options.extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    server.stdout?.on("data", (chunk: Buffer) => {
      if (debug) {
        process.stdout.write(`${prefix} [next] ${chunk}`)
      }
    })
    server.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`${prefix} [next] ${chunk}`)
    })

    await waitForServer(`${baseUrl}/login`, server)
    console.log(`${prefix} Next standalone server on ${baseUrl}`)

    // Warm the storefront resolver before any capture/navigation. The route's
    // first resolution can race the pool starting up under scripted load; the
    // page caches a null result for its revalidate window, so a single warm
    // request (retried until it resolves) keeps storefront assertions
    // deterministic.
    await warmStorefront(appPort, prefix)

    const executablePath = resolveChromiumExecutable()
    browser = await chromium.launch({
      headless: true,
      executablePath,
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        // The VM routes external traffic through an HTTP proxy; the storefront
        // host is served locally, so bypass the proxy for the browser entirely.
        "--no-proxy-server",
        `--host-resolver-rules=MAP ${STOREFRONT_HOST} 127.0.0.1`,
      ],
    })

    const activeServer = server
    const activeBrowser = browser

    return {
      db,
      seed,
      dbPort,
      appPort,
      baseUrl,
      storefrontHost: STOREFRONT_HOST,
      storefrontUrl,
      server: activeServer,
      browser: activeBrowser,
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
        return (await db.query<T>(sql, params)).rows
      },
      openContext(contextOptions) {
        return activeBrowser.newContext({
          viewport: contextOptions?.viewport ?? { width: 1440, height: 900 },
          deviceScaleFactor: 1,
          reducedMotion: "reduce",
        })
      },
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}

// ---------------------------------------------------------------------------
// Database fixtures for browser flows
// ---------------------------------------------------------------------------

export async function insertVerifiedUser(
  db: PGlite,
  input: { email: string; fullName: string; password: string },
): Promise<string> {
  const passwordHash = await hashPassword(input.password)
  const inserted = await db.query<{ id: string }>(
    `insert into public.auth_users
       (email, password_hash, email_verified_at)
     values ($1, $2, now())
     returning id::text as id`,
    [input.email.trim().toLowerCase(), passwordHash],
  )
  const id = inserted.rows[0]!.id

  await db.query(
    `insert into public.profiles (id, email, full_name)
     values ($1, $2, $3)
     on conflict do nothing`,
    [id, input.email.trim().toLowerCase(), input.fullName],
  )

  return id
}

export async function insertAuthToken(
  db: PGlite,
  input: {
    userId: string
    purpose: "email_verify" | "password_reset"
    token: string
    ttlMs?: number
  },
): Promise<void> {
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? 60 * 60 * 1000))
  await db.query(
    `insert into public.auth_tokens
       (user_id, purpose, token_hash, expires_at, created_at)
     values ($1, $2, $3, $4, now())`,
    [
      input.userId,
      input.purpose,
      hashToken(input.token),
      expiresAt.toISOString(),
    ],
  )
}

export async function insertInvitation(
  db: PGlite,
  input: {
    workspaceId: string
    email: string
    role: "ADMIN" | "STAFF"
    invitedBy: string
    token: string
    ttlMs?: number
  },
): Promise<string> {
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? 7 * 24 * 60 * 60 * 1000))
  const inserted = await db.query<{ id: string }>(
    `insert into public.workspace_invitations
       (workspace_id, email, role, token_hash, invited_by, expires_at)
     values ($1, $2, $3, $4, $5, $6)
     returning id::text as id`,
    [
      input.workspaceId,
      input.email.trim().toLowerCase(),
      input.role,
      hashInvitationToken(input.token),
      input.invitedBy,
      expiresAt.toISOString(),
    ],
  )

  return inserted.rows[0]!.id
}

export async function createWorkspaceForUser(
  db: PGlite,
  userId: string,
  input: { name: string; slug: string; planKey?: string },
): Promise<{ id: string; slug: string }> {
  return withActor(db, { actor: "user", userId }, async () => {
    const created = await db.query<{ id: string; slug: string }>(
      `select * from public.create_workspace($1, $2, $3, $4::public.plan_interval)`,
      [input.name, input.slug, input.planKey ?? "FREE", "MONTHLY"],
    )
    return created.rows[0]!
  })
}
