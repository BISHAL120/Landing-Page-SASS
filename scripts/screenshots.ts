/**
 * Reproducible design-review screenshot rig.
 *
 * Boots an in-memory PGlite database, applies db/migrations and seeds a demo
 * workspace/store/product/published page plus demo, onboarding and platform
 * admin accounts (sessions minted with the application's own session code),
 * serves it over TCP through @electric-sql/pglite-socket, runs the production
 * standalone build against it, and captures desktop + mobile screenshots with
 * Playwright.
 *
 * The environment boot lives in tests/e2e/rig.ts so the E2E flow suite and this
 * screenshot rig share one setup.
 *
 * Usage:
 *   pnpm screenshots                 # build + serve + capture
 *   pnpm screenshots --skip-build    # reuse the last production build
 *
 * Screenshots land in
 * ~/workspace/goals/landing-page-sass-bikry-completion/files/redesign-screenshots.
 */

import { readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import type { Browser, BrowserContext } from "playwright"

import {
  bootRig,
  ROOT,
  WORKSPACE_SLUG,
  type SeedResult,
} from "../tests/e2e/rig.ts"

const OUT_DIR = join(
  homedir(),
  "workspace/goals/landing-page-sass-bikry-completion/files/redesign-screenshots",
)

function cliValue(flag: string): string | undefined {
  const prefix = `${flag}=`
  const entry = process.argv.find((arg) => arg.startsWith(prefix))
  return entry?.slice(prefix.length)
}

const SKIP_BUILD = process.argv.includes("--skip-build")
const DEBUG = process.argv.includes("--debug")
const ONLY = (cliValue("--only") ?? "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean)

type Target = {
  name: string
  url: string
  session?: "demo" | "new" | "admin"
  fullPage?: boolean
  /** Capture a specific section element instead of the page. */
  sectionIndex?: number
  headers?: Record<string, string>
}

type ScreenshotResult = {
  file: string
  name: string
  viewport: string
  url: string
  status: number | null
  consoleErrors: string[]
  pageErrors: string[]
}

async function captureTarget(
  browser: Browser,
  viewport: { name: string; width: number; height: number },
  target: Target,
  contextBase: {
    baseUrl: string
    tokens: SeedResult["sessions"]
    heroImage: Buffer
  },
): Promise<ScreenshotResult> {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  })

  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  try {
    if (target.session) {
      await context.addCookies([
        {
          name: "bikry_session",
          value: contextBase.tokens[target.session],
          url: contextBase.baseUrl,
          httpOnly: true,
          sameSite: "Lax",
          secure: false,
        },
      ])
    }

    // Local R2 is not running; product images resolve through /api/v1/media.
    // Serve the bundled hero artwork so storefront sections render complete.
    await context.route("**/api/v1/media/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        body: contextBase.heroImage,
      }),
    )

    const page = await context.newPage()
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text())
      }
    })
    page.on("pageerror", (error) => {
      pageErrors.push(error.message)
    })

    const response = await page.goto(target.url, {
      waitUntil: "networkidle",
      timeout: 60_000,
    })
    const status = response?.status() ?? null

    await page.evaluate(() => document.fonts.ready).catch(() => {})
    // Full-page screenshots do not scroll, so lazy images below the fold stay
    // unloaded and appear as empty cards. Walk the page once to trigger them,
    // then return to the top before capturing.
    await page
      .evaluate(async () => {
        const step = Math.max(Math.floor(window.innerHeight * 0.8), 400)
        const height = () => document.documentElement.scrollHeight
        for (let y = 0; y < height(); y += step) {
          window.scrollTo(0, y)
          await new Promise((resolveJump) => setTimeout(resolveJump, 90))
        }
        window.scrollTo(0, 0)
      })
      .catch(() => {})
    await page
      .waitForFunction(
        () =>
          Array.from(document.images).every(
            (image) => image.complete && image.naturalWidth > 0,
          ),
        null,
        { timeout: 8000 },
      )
      .catch(() => {})
    await page.waitForTimeout(400)

    const file = `${target.name}-${viewport.name}.png`
    const path = join(OUT_DIR, file)

    if (target.sectionIndex !== undefined) {
      const sections = page.locator("main > section")
      const count = await sections.count()
      if (target.sectionIndex < count) {
        await sections.nth(target.sectionIndex).scrollIntoViewIfNeeded()
        await page.waitForTimeout(250)
        await sections.nth(target.sectionIndex).screenshot({ path })
      } else {
        await page.screenshot({ path, fullPage: false })
      }
    } else if (target.fullPage === true) {
      // Chromium's full-page capture can leave an unpainted strip at the very
      // bottom of long pages. Growing the viewport to the document height so
      // the whole page is painted in one frame avoids that artifact.
      let height = await page.evaluate(
        () => document.documentElement.scrollHeight,
      )
      for (let pass = 0; pass < 3; pass += 1) {
        await page.setViewportSize({
          width: viewport.width,
          height: Math.max(Math.ceil(height), viewport.height),
        })
        await page.waitForTimeout(250)
        const next = await page.evaluate(
          () => document.documentElement.scrollHeight,
        )
        if (Math.abs(next - height) <= 2) break
        height = next
      }
      await page.screenshot({ path })
    } else {
      await page.screenshot({ path, fullPage: false })
    }

    return {
      file,
      name: target.name,
      viewport: viewport.name,
      url: target.url,
      status,
      consoleErrors,
      pageErrors,
    }
  } finally {
    await context.close().catch(() => {})
  }
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true })

  const rig = await bootRig({
    skipBuild: SKIP_BUILD,
    debug: DEBUG,
    prefix: "[screenshots]",
  })

  try {
    const {
      baseUrl,
      storefrontUrl,
      browser,
      seed,
    } = rig

    const heroImage = readFileSync(
      join(ROOT, "design/storefront-hero-images/01-headphones.png"),
    )

    const only = ONLY

    const targetList: Target[] = (
      [
        { name: "landing", url: `${baseUrl}/`, fullPage: true },
        { name: "login", url: `${baseUrl}/login` },
        { name: "signup", url: `${baseUrl}/signup` },
        { name: "forgot-password", url: `${baseUrl}/forgot-password` },
        { name: "onboarding", url: `${baseUrl}/onboarding`, session: "new" },
        {
          name: "dashboard",
          url: `${baseUrl}/dashboard/${WORKSPACE_SLUG}`,
          session: "demo",
          fullPage: true,
        },
        {
          name: "billing",
          url: `${baseUrl}/billing/${WORKSPACE_SLUG}`,
          session: "demo",
          fullPage: true,
        },
        {
          name: "marketplace",
          url: `${baseUrl}/dashboard/${WORKSPACE_SLUG}/marketplace`,
          session: "demo",
          fullPage: true,
        },
        { name: "admin", url: `${baseUrl}/admin`, session: "admin", fullPage: true },
        { name: "storefront-home", url: storefrontUrl, fullPage: true },
        {
          name: "storefront-product",
          url: storefrontUrl,
          sectionIndex: 1,
        },
        {
          name: "storefront-checkout",
          url: storefrontUrl,
          sectionIndex: 6,
        },
      ] satisfies Target[]
    ).filter((target) => only.length === 0 || only.includes(target.name))

    const viewports = [
      { name: "desktop", width: 1440, height: 900 },
      { name: "mobile", width: 390, height: 844 },
    ]

    const results: ScreenshotResult[] = []
    const contextBase = {
      baseUrl,
      tokens: seed.sessions,
      heroImage,
    }

    for (const viewport of viewports) {
      console.log(`[screenshots] capturing ${viewport.name}…`)
      for (const target of targetList) {
        const result = await captureTarget(
          browser,
          viewport,
          target,
          contextBase,
        )
        results.push(result)
        const bad =
          (result.status !== null && result.status >= 400) ||
          result.pageErrors.length > 0
        console.log(
          `  ${bad ? "!!" : "ok"} ${result.file} (status ${result.status ?? "?"})`,
        )
        if (result.pageErrors.length > 0) {
          console.log(`     page errors: ${result.pageErrors.join(" | ")}`)
        }
        if (result.consoleErrors.length > 0 && DEBUG) {
          console.log(`     console: ${result.consoleErrors.join(" | ")}`)
        }
      }
    }

    writeFileSync(
      join(OUT_DIR, "manifest.json"),
      `${JSON.stringify(results, null, 2)}\n`,
    )

    const failures = results.filter(
      (result) =>
        (result.status !== null && result.status >= 400) ||
        result.pageErrors.length > 0,
    )
    console.log(
      `[screenshots] wrote ${results.length} screenshots to ${OUT_DIR} (${failures.length} flagged)`,
    )

    if (failures.length > 0) {
      for (const failure of failures) {
        console.error(
          `[screenshots] ${failure.file}: status=${failure.status} pageErrors=${failure.pageErrors.join(" | ")}`,
        )
      }
      process.exitCode = 1
    }
  } finally {
    await rig.stop()
  }
}

main().catch((error) => {
  console.error("[screenshots] failed:", error)
  process.exit(1)
})
