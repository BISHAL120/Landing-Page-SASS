/**
 * E2E-1 — Visitor & auth user-flow suite (part 1).
 *
 * Boots the shared rig (in-memory PGlite + migrations + seed + production
 * standalone server + Playwright) and drives real browser UI flows:
 * landing/pricing, signup + email verification, login, password reset, TOTP
 * 2FA, onboarding, dashboard, stores, products, page editor + publish,
 * invitations and account security/logout.
 *
 * Local email delivery is not configured (no RESEND_API_KEY / EMAIL_SENDER).
 * Where the app sends a verification or reset link by email, the flow performs
 * the real UI submission (which creates the token row) and then seeds a
 * known plaintext token directly in public.auth_tokens so the callback link can
 * still be exercised end to end. Invitation email dispatch is marked SKIPPED
 * for the same reason; the accept flow uses a seeded invitation token.
 *
 *   pnpm test:e2e:visitor
 *   pnpm test:e2e:visitor --skip-build
 */

import { createHash, randomUUID } from "node:crypto"

import type { BrowserContext, Page } from "playwright"

import { generateTotp } from "../../lib/auth/totp.ts"
import { generateToken } from "../../lib/auth/tokens.ts"
import {
  bootRig,
  createWorkspaceForUser,
  DEMO_EMAIL,
  DEMO_PASSWORD,
  insertAuthToken,
  insertInvitation,
  insertVerifiedUser,
  NEW_EMAIL,
  TEST_TOTP_ENCRYPTION_KEY,
  WORKSPACE_SLUG,
} from "./rig.ts"

const SKIP_BUILD = process.argv.includes("--skip-build")
const DEBUG = process.argv.includes("--debug")

const SIGNUP_EMAIL = "visitor@bikry.bd"
const SIGNUP_PASSWORD = "VisitorPass2026!"
const RESET_NEW_PASSWORD = "ResetPass2026!"
const MFA_EMAIL = "mfa@bikry.bd"
const MFA_PASSWORD = "MfaPass2026!"
const MFA_SLUG = "mfa-space"
const INVITEE_EMAIL = "invitee@bikry.bd"
const INVITEE_PASSWORD = "InviteePass2026!"

type FlowStats = {
  name: string
  passed: number
  failed: number
  skipped: number
  failures: string[]
  skips: string[]
  pass(label: string): void
  fail(label: string, detail?: unknown): void
  check(label: string, passed: boolean, detail?: unknown): void
  skip(label: string, reason: string): void
}

function createFlowStats(name: string): FlowStats {
  const stats: FlowStats = {
    name,
    passed: 0,
    failed: 0,
    skipped: 0,
    failures: [],
    skips: [],
    pass(label) {
      stats.passed += 1
      console.log(`  PASS  ${label}`)
    },
    fail(label, detail) {
      stats.failed += 1
      const suffix =
        detail === undefined
          ? ""
          : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`
      stats.failures.push(`${label}${suffix}`)
      console.error(`  FAIL  ${label}${suffix}`)
    },
    check(label, passed, detail) {
      if (passed) {
        stats.pass(label)
      } else {
        stats.fail(label, detail)
      }
    },
    skip(label, reason) {
      stats.skipped += 1
      stats.skips.push(`${label} — ${reason}`)
      console.log(`  SKIP  ${label} — ${reason}`)
    },
  }
  return stats
}

async function goto(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 })
}

async function expectText(
  page: Page,
  text: string | RegExp,
  timeout = 30_000,
): Promise<void> {
  await page.getByText(text).first().waitFor({ state: "visible", timeout })
}

async function expectHeading(
  page: Page,
  text: string | RegExp,
  timeout = 30_000,
): Promise<void> {
  await page
    .getByRole("heading", { name: text })
    .first()
    .waitFor({ state: "visible", timeout })
}

async function loginViaUi(
  page: Page,
  baseUrl: string,
  email: string,
  password: string,
  expectedUrl: RegExp | string,
): Promise<void> {
  await goto(page, `${baseUrl}/login`)
  await page.locator("#email").fill(email)
  await page.locator("#password").fill(password)
  await Promise.all([
    page.waitForURL(expectedUrl, { timeout: 45_000 }),
    page.getByRole("button", { name: "Sign In" }).click(),
  ])
}

async function fillHydrated(
  page: Page,
  selector: string,
  value: string,
): Promise<void> {
  // Wait for React hydration so fill() cannot interleave with the initial
  // defaultValue render and append to the value already in the input.
  await page.waitForFunction(
    (sel) => {
      const element = document.querySelector(sel)
      return (
        element !== null &&
        Object.keys(element).some(
          (key) =>
            key.startsWith("__reactProps$") ||
            key.startsWith("__reactFiber$"),
        )
      )
    },
    selector,
    { timeout: 30_000 },
  )
  const locator = page.locator(selector)
  await locator.fill(value)
  if ((await locator.inputValue()) !== value) {
    await locator.fill(value)
  }
}

async function withContext(
  rig: Awaited<ReturnType<typeof bootRig>>,
  run: (page: Page, context: BrowserContext) => Promise<void>,
): Promise<void> {
  const context = await rig.openContext()
  const page = await context.newPage()
  page.setDefaultTimeout(45_000)
  try {
    await run(page, context)
  } finally {
    await context.close().catch(() => {})
  }
}

async function userIdByEmail(
  rig: Awaited<ReturnType<typeof bootRig>>,
  email: string,
): Promise<string> {
  const rows = await rig.query<{ id: string }>(
    `select id::text as id from public.auth_users where lower(email) = lower($1)`,
    [email],
  )
  return rows[0]?.id ?? ""
}

async function ensureSafeTotpStepMoment(): Promise<void> {
  // Leave plenty of room inside the current 30s step so the deliberately
  // previous-step enrollment code is still inside the server's ±1 window.
  while (Date.now() % 30_000 > 18_000) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 500))
  }
}

async function waitForUnusedTotpStep(lastUsedStep: number): Promise<void> {
  while (Math.floor(Date.now() / 1000 / 30) <= lastUsedStep) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 1000))
  }
}

async function main(): Promise<void> {
  const rig = await bootRig({
    skipBuild: SKIP_BUILD,
    debug: DEBUG,
    prefix: "[e2e]",
    extraEnv: {
      AUTH_TOTP_ENCRYPTION_KEY:
        process.env.AUTH_TOTP_ENCRYPTION_KEY ?? TEST_TOTP_ENCRYPTION_KEY,
    },
  })

  const results: FlowStats[] = []

  try {
    // Fixtures that exist only to give flows a clean, independent account.
    const mfaUserId = await insertVerifiedUser(rig.db, {
      email: MFA_EMAIL,
      fullName: "MFA Operator",
      password: MFA_PASSWORD,
    })
    await createWorkspaceForUser(rig.db, mfaUserId, {
      name: "MFA Space",
      slug: MFA_SLUG,
    })

    const inviteeUserId = await insertVerifiedUser(rig.db, {
      email: INVITEE_EMAIL,
      fullName: "Invitee Rahman",
      password: INVITEE_PASSWORD,
    })

    const state: {
      createdStoreId?: string
      publishedHeading?: string
    } = {}

    const flows: Array<{
      name: string
      run: (ctx: FlowStats) => Promise<void>
    }> = [
      // -------------------------------------------------------------------
      // 1. Visitor landing, pricing in BDT, CTA to signup
      // -------------------------------------------------------------------
      {
        name: "1. Visitor landing, BDT pricing, signup CTA",
        run: async (ctx) => {
          await withContext(rig, async (page) => {
            await goto(page, `${rig.baseUrl}/`)

            await expectHeading(page, /Build a Storefront That Sells/i)
            ctx.pass("landing hero renders")

            const pricing = page.locator("#pricing")
            await pricing.waitFor({ state: "visible", timeout: 30_000 })
            const pricingText = (await pricing.innerText()).replace(/\u00a0/g, " ")

            ctx.check(
              "pricing section shows BDT placeholder prices",
              pricingText.includes("৳2,900") &&
                pricingText.includes("৳9,900") &&
                pricingText.includes("BDT"),
              pricingText.slice(0, 400),
            )

            const pricingNonBdt = await rig.query<{ count: string }>(
              `select count(*)::text as count from public.plan_prices
               where active = true and currency <> 'BDT'`,
            )
            ctx.check(
              "plan catalogue prices are BDT-only",
              pricingNonBdt[0]?.count === "0",
              pricingNonBdt,
            )

            const planSignupLinks = await page
              .locator('#pricing a[href^="/signup?plan="]')
              .count()
            ctx.check(
              "pricing cards link to signup with the chosen plan",
              planSignupLinks > 0,
              { planSignupLinks },
            )

            await Promise.all([
              page.waitForURL("**/signup", { timeout: 45_000 }),
              page.getByRole("link", { name: "Create Your Store" }).first().click(),
            ])
            await expectHeading(page, "Create your account")
            ctx.pass("hero CTA opens the signup page")
          })
        },
      },

      // -------------------------------------------------------------------
      // 2. Signup -> verify-email state -> verification callback
      // -------------------------------------------------------------------
      {
        name: "2. Signup and email verification",
        run: async (ctx) => {
          await withContext(rig, async (page, context) => {
            await goto(page, `${rig.baseUrl}/signup`)
            await page.locator("#full-name").fill("Rakib Hasan")
            await page.locator("#email").fill(SIGNUP_EMAIL)
            await page.locator("#phone").fill("01712345678")
            await page.locator("#password").fill(SIGNUP_PASSWORD)
            await page.locator("#confirm-password").fill(SIGNUP_PASSWORD)
            await page.getByRole("checkbox").first().click()

            await Promise.all([
              page.waitForURL("**/verify-email", { timeout: 45_000 }),
              page.getByRole("button", { name: "Create Account" }).click(),
            ])

            await expectHeading(page, "Check your email")
            await expectText(page, `We sent a confirmation link to ${SIGNUP_EMAIL}.`)

            const cookies = await context.cookies(
              `${rig.baseUrl}/verify-email`,
            )
            const signupEmailCookie = cookies.find(
              (cookie) => cookie.name === "lc-signup-email",
            )
            ctx.check(
              "verify-email page reads the address from the signup cookie",
              decodeURIComponent(signupEmailCookie?.value ?? "") === SIGNUP_EMAIL,
              signupEmailCookie,
            )

            const created = await rig.query<{
              id: string
              email_verified_at: string | null
            }>(
              `select id::text as id, email_verified_at::text as email_verified_at
               from public.auth_users where lower(email) = lower($1)`,
              [SIGNUP_EMAIL],
            )
            ctx.check(
              "signup creates an unverified account",
              created.length === 1 && created[0]?.email_verified_at === null,
              created,
            )

            const profile = await rig.query<{
              full_name: string
              phone: string | null
            }>(
              `select full_name, phone from public.profiles where lower(email) = lower($1)`,
              [SIGNUP_EMAIL],
            )
            ctx.check(
              "signup persists the full name on the profile",
              profile[0]?.full_name === "Rakib Hasan",
              profile,
            )

            await page.getByRole("button", { name: "Resend confirmation email" }).click()
            await expectText(page, "Confirmation email sent again.")
            ctx.pass("resend confirmation action reports its uniform status")

            // Local email is not configured; seed a known verification token
            // for the same user so the real callback can be exercised.
            const userId = created[0]?.id ?? ""
            const verifyToken = generateToken()
            await insertAuthToken(rig.db, {
              userId,
              purpose: "email_verify",
              token: verifyToken,
            })

            await goto(
              page,
              `${rig.baseUrl}/auth/callback?purpose=verify&token=${encodeURIComponent(
                verifyToken,
              )}&next=/onboarding`,
            )
            await page.waitForURL("**/onboarding", { timeout: 45_000 })
            await expectHeading(page, "Name your workspace")

            const verified = await rig.query<{
              email_verified_at: string | null
            }>(
              `select email_verified_at::text as email_verified_at
               from public.auth_users where id = $1`,
              [userId],
            )
            ctx.check(
              "verification callback marks the address verified and starts a session",
              verified[0]?.email_verified_at !== null &&
                (await context.cookies(rig.baseUrl)).some(
                  (cookie) =>
                    cookie.name === "bikry_session" && cookie.value.length > 0,
                ),
              verified,
            )

            ctx.check(
              "signup collects a BD phone, stored normalised as +880",
              profile[0]?.phone === "+8801712345678",
              profile,
            )
          })
        },
      },

      // -------------------------------------------------------------------
      // 3. Login: wrong password rejected, correct password succeeds
      // -------------------------------------------------------------------
      {
        name: "3. Login wrong password rejected, correct succeeds",
        run: async (ctx) => {
          await withContext(rig, async (page) => {
            await goto(page, `${rig.baseUrl}/login`)
            await page.locator("#email").fill(DEMO_EMAIL)
            await page.locator("#password").fill("WrongPassword2026!")
            await page.getByRole("button", { name: "Sign In" }).click()

            await expectText(page, "Incorrect email or password.")
            ctx.check(
              "wrong password is rejected with the generic message",
              page.url().includes("/login"),
              page.url(),
            )

            await page.locator("#password").fill(DEMO_PASSWORD)
            await Promise.all([
              page.waitForURL(`**/dashboard/${WORKSPACE_SLUG}`, {
                timeout: 45_000,
              }),
              page.getByRole("button", { name: "Sign In" }).click(),
            ])
            await expectHeading(page, "Dhaka Threads")
            ctx.pass("correct password signs in and routes to the workspace")
          })
        },
      },

      // -------------------------------------------------------------------
      // 4. Forgot password -> reset token -> login with new password
      // -------------------------------------------------------------------
      {
        name: "4. Forgot password and reset",
        run: async (ctx) => {
          const oldContext = await rig.openContext()
          const oldPage = await oldContext.newPage()
          oldPage.setDefaultTimeout(20_000)

          try {
            // Establish an older session that the reset must revoke.
            await loginViaUi(
              oldPage,
              rig.baseUrl,
              NEW_EMAIL,
              DEMO_PASSWORD,
              "**/onboarding",
            )
            ctx.pass("pre-reset session signs in")

            await withContext(rig, async (page) => {
              await goto(page, `${rig.baseUrl}/forgot-password`)
              await page.locator("#email").fill(NEW_EMAIL)
              await page.getByRole("button", { name: "Send Reset Link" }).click()
              await expectText(
                page,
                "If an account exists for that address, a reset link is on its way.",
              )
              ctx.pass("forgot-password submits with the uniform response")

              const userId = await userIdByEmail(rig, NEW_EMAIL)
              const resetToken = generateToken()
              await insertAuthToken(rig.db, {
                userId,
                purpose: "password_reset",
                token: resetToken,
              })

              await goto(
                page,
                `${rig.baseUrl}/auth/callback?purpose=reset&token=${encodeURIComponent(
                  resetToken,
                )}`,
              )
              await page.waitForURL("**/reset-password", { timeout: 45_000 })
              await expectHeading(page, "Create a new password.")

              await page.locator("#new-password").fill(RESET_NEW_PASSWORD)
              await page.locator("#confirm-password").fill(RESET_NEW_PASSWORD)
              await Promise.all([
                page.waitForURL("**/login", { timeout: 45_000 }),
                page.getByRole("button", { name: "Reset Password" }).click(),
              ])
              ctx.pass("reset link opens the form and sets the new password")

              // Old password must now be rejected.
              await page.locator("#email").fill(NEW_EMAIL)
              await page.locator("#password").fill(DEMO_PASSWORD)
              await page.getByRole("button", { name: "Sign In" }).click()
              await expectText(page, "Incorrect email or password.")
              ctx.check(
                "old password is rejected after reset",
                page.url().includes("/login"),
                page.url(),
              )

              // New password must sign in.
              await page.locator("#password").fill(RESET_NEW_PASSWORD)
              await Promise.all([
                page.waitForURL("**/onboarding", { timeout: 45_000 }),
                page.getByRole("button", { name: "Sign In" }).click(),
              ])
              await expectHeading(page, "Name your workspace")
              ctx.pass("login succeeds with the new password")
            })

            // The pre-reset session must have been revoked.
            await goto(oldPage, `${rig.baseUrl}/dashboard`)
            await oldPage.waitForURL("**/login**", { timeout: 45_000 })
            ctx.check(
              "password reset revokes existing sessions",
              oldPage.url().includes("/login"),
              oldPage.url(),
            )
          } finally {
            await oldContext.close().catch(() => {})
          }
        },
      },

      // -------------------------------------------------------------------
      // 5. 2FA: enroll TOTP, logout, challenge, wrong + correct code, partial
      // -------------------------------------------------------------------
      {
        name: "5. Two-factor authentication",
        run: async (ctx) => {
          await withContext(rig, async (page, context) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              MFA_EMAIL,
              MFA_PASSWORD,
              `**/dashboard/${MFA_SLUG}`,
            )
            await expectHeading(page, "MFA Space")
            ctx.pass("fixture user signs in")

            await goto(page, `${rig.baseUrl}/account/security`)
            await expectHeading(page, "Account security")
            await page.getByRole("button", { name: "Set up authenticator" }).click()
            await page
              .locator('img[alt="Authenticator QR code"]')
              .waitFor({ state: "visible", timeout: 30_000 })
            const secret = ((await page.locator("code").first().innerText()) ?? "")
              .trim()
            ctx.check(
              "enrollment shows a QR code and setup secret",
              secret.length >= 16,
              { secretLength: secret.length },
            )

            // Enrol with the previous step's code so the replay guard accepts a
            // fresh current-step code at login without waiting 30 seconds.
            await ensureSafeTotpStepMoment()
            const enrollCode = generateTotp(secret, {
              at: new Date(Date.now() - 30_000),
            })
            const otp = page.locator("input[data-input-otp]")
            await otp.fill(enrollCode)
            await Promise.all([
              page.waitForURL(`**/dashboard/${MFA_SLUG}`, { timeout: 45_000 }),
              page.getByRole("button", { name: "Verify and enable" }).click(),
            ])
            ctx.pass("TOTP enrollment verifies and redirects to the dashboard")

            const factors = await rig.query<{
              verified_at: string | null
              last_used_step: string | null
              secret_encrypted: string
            }>(
              `select verified_at::text as verified_at,
                      last_used_step::text as last_used_step,
                      secret_encrypted
               from public.auth_totp_factors
               where user_id = $1 order by created_at desc limit 1`,
              [mfaUserId],
            )
            ctx.check(
              "verified factor is stored encrypted and marked verified",
              factors.length === 1 &&
                factors[0]?.verified_at !== null &&
                factors[0]?.secret_encrypted.startsWith("v1:"),
              factors.map((row) => ({
                verified_at: row.verified_at,
                last_used_step: row.last_used_step,
              })),
            )
            const lastUsedStep = Number(factors[0]?.last_used_step ?? -1)

            // Logout through the dashboard header.
            await Promise.all([
              page.waitForURL("**/login", { timeout: 45_000 }),
              page.getByRole("button", { name: "Sign out" }).click(),
            ])
            const afterLogout = await context.cookies(rig.baseUrl)
            ctx.check(
              "logout clears the session cookie",
              !afterLogout.some(
                (cookie) =>
                  cookie.name === "bikry_session" && cookie.value.length > 0,
              ),
              afterLogout.map((cookie) => cookie.name),
            )

            // Login now requires the second factor.
            await page.locator("#email").fill(MFA_EMAIL)
            await page.locator("#password").fill(MFA_PASSWORD)
            await Promise.all([
              page.waitForURL(/\/two-factor-authentication/, { timeout: 45_000 }),
              page.getByRole("button", { name: "Sign In" }).click(),
            ])
            await expectHeading(page, "Two-factor authentication")
            ctx.pass("login with a verified factor routes to the TOTP challenge")

            // Partial session must not authenticate a protected page.
            const partialCookie = (await context.cookies(rig.baseUrl)).find(
              (cookie) => cookie.name === "bikry_session",
            )
            await goto(page, `${rig.baseUrl}/dashboard/${MFA_SLUG}`)
            await page.waitForURL(/\/two-factor-authentication/, { timeout: 45_000 })
            const partialRows = partialCookie
              ? await rig.query<{ pending_totp: boolean; revoked_at: string | null }>(
                  `select pending_totp, revoked_at::text as revoked_at
                   from public.auth_sessions where token_hash = $1`,
                  [
                    createHash("sha256")
                      .update(partialCookie.value)
                      .digest("hex"),
                  ],
                )
              : []
            ctx.check(
              "partial 2FA session does not authenticate a protected page",
              page.url().includes("/two-factor-authentication") &&
                !page.url().includes(`/dashboard/${MFA_SLUG}`) &&
                partialRows[0]?.pending_totp === true,
              { url: page.url(), partialRows },
            )

            // Wrong code rejected.
            const currentCode = generateTotp(secret, { at: new Date() })
            const wrongCode = currentCode === "000000" ? "111111" : "000000"
            await page.locator("input[data-input-otp]").fill(wrongCode)
            await page.getByRole("button", { name: "Verify Code" }).click()
            await expectText(
              page,
              "That code is not valid. Check your authenticator app and try again.",
            )
            ctx.check(
              "wrong TOTP code is rejected",
              page.url().includes("/two-factor-authentication"),
              page.url(),
            )

            // Correct code succeeds (in a step newer than the enrolment step).
            await waitForUnusedTotpStep(lastUsedStep)
            const loginCode = generateTotp(secret, { at: new Date() })
            await page.locator("input[data-input-otp]").fill(loginCode)
            await Promise.all([
              page.waitForURL(`**/dashboard/${MFA_SLUG}`, { timeout: 45_000 }),
              page.getByRole("button", { name: "Verify Code" }).click(),
            ])
            await expectHeading(page, "MFA Space")
            ctx.pass("correct TOTP code completes the challenge")

            const fullCookie = (await context.cookies(rig.baseUrl)).find(
              (cookie) => cookie.name === "bikry_session",
            )
            const fullRows = fullCookie
              ? await rig.query<{ pending_totp: boolean }>(
                  `select pending_totp from public.auth_sessions where token_hash = $1`,
                  [
                    createHash("sha256")
                      .update(fullCookie.value)
                      .digest("hex"),
                  ],
                )
              : []
            ctx.check(
              "completed session is full assurance",
              fullRows[0]?.pending_totp === false,
              fullRows,
            )
          })
        },
      },

      // -------------------------------------------------------------------
      // 6. Onboarding: new user creates a workspace
      // -------------------------------------------------------------------
      {
        name: "6. Onboarding creates a workspace",
        run: async (ctx) => {
          await withContext(rig, async (page) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              SIGNUP_EMAIL,
              SIGNUP_PASSWORD,
              "**/onboarding",
            )
            await expectHeading(page, "Name your workspace")

            await page.locator("#name").fill("E2E Wireless")
            await page.locator("#slug").fill("e2e-wireless")
            await page
              .getByText("Available", { exact: true })
              .waitFor({ state: "visible", timeout: 30_000 })
            await Promise.all([
              page.waitForURL("**/dashboard/e2e-wireless", { timeout: 45_000 }),
              page.getByRole("button", { name: "Create Workspace" }).click(),
            ])
            await expectHeading(page, "E2E Wireless", 60_000)
            ctx.pass("new user creates a workspace and lands on its dashboard")

            const rows = await rig.query<{
              slug: string
              role: string
              status: string
            }>(
              `select w.slug, m.role::text as role, m.status::text as status
               from public.workspaces w
               join public.workspace_memberships m on m.workspace_id = w.id
               join public.auth_users u on u.id = m.user_id
               where w.slug = $1 and lower(u.email) = lower($2)`,
              ["e2e-wireless", SIGNUP_EMAIL],
            )
            ctx.check(
              "workspace and OWNER membership are persisted",
              rows.length === 1 &&
                rows[0]?.role === "OWNER" &&
                rows[0]?.status === "ACTIVE",
              rows,
            )
          })
        },
      },

      // -------------------------------------------------------------------
      // 7. Dashboard loads for workspace, shows seeded data
      // -------------------------------------------------------------------
      {
        name: "7. Seeded workspace dashboard",
        run: async (ctx) => {
          await withContext(rig, async (page) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              DEMO_EMAIL,
              DEMO_PASSWORD,
              `**/dashboard/${WORKSPACE_SLUG}`,
            )
            await expectHeading(page, "Dhaka Threads")
            await expectText(page, "Sonic One")
            await expectText(page, "Sonic One Noise Cancelling Headphones")
            await expectText(page, "৳2,900")
            await expectText(page, "Your workspace overview.")
            ctx.pass("dashboard renders seeded workspace, store and product data")

            const stores = await rig.query<{
              name: string
              status: string
              product_title: string
            }>(
              `select s.name, s.status::text as status, p.title as product_title
               from public.stores s
               join public.products p on p.store_id = s.id
               where s.workspace_id = $1`,
              [rig.seed.workspaceId],
            )
            ctx.check(
              "seeded store is published with its product",
              stores.some(
                (row) =>
                  row.name === "Sonic One" &&
                  row.status === "PUBLISHED" &&
                  row.product_title === "Sonic One Noise Cancelling Headphones",
              ),
              stores,
            )
          })
        },
      },

      // -------------------------------------------------------------------
      // 8. Stores CRUD: create, edit settings, list
      // -------------------------------------------------------------------
      {
        name: "8. Stores create / settings / list",
        run: async (ctx) => {
          await withContext(rig, async (page) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              DEMO_EMAIL,
              DEMO_PASSWORD,
              `**/dashboard/${WORKSPACE_SLUG}`,
            )
            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores/new`,
            )
            await page.locator("#name").fill("E2E Essentials")
            await page.locator("#subdomain").fill("e2e-essentials")
            await page
              .getByText("Available", { exact: true })
              .waitFor({ state: "visible", timeout: 30_000 })

            const currencyValue = await page.locator("#currency").inputValue()
            ctx.check(
              "new store defaults to BDT currency",
              currencyValue === "BDT",
              currencyValue,
            )

            await Promise.all([
              page.waitForURL(
                /\/dashboard\/dhaka-threads\/stores\/[0-9a-f-]+$/,
                { timeout: 45_000 },
              ),
              page.getByRole("button", { name: "Create Store" }).click(),
            ])
            await expectHeading(page, "E2E Essentials")
            const storeId = page.url().split("/").pop() ?? ""
            state.createdStoreId = storeId
            ctx.check(
              "store creation lands on the store page",
              /^[0-9a-f-]{36}$/.test(storeId),
              page.url(),
            )

            const storeRows = await rig.query<{
              name: string
              subdomain: string
              currency: string
            }>(
              `select name, subdomain, currency from public.stores
               where id = $1 and workspace_id = $2`,
              [storeId, rig.seed.workspaceId],
            )
            ctx.check(
              "created store is persisted in BDT",
              storeRows[0]?.name === "E2E Essentials" &&
                storeRows[0]?.subdomain === "e2e-essentials" &&
                storeRows[0]?.currency === "BDT",
              storeRows,
            )

            // Edit settings.
            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores/${storeId}/settings`,
            )
            await expectHeading(page, "Store settings")
            await page.locator("#tagline").fill("Handmade in Dhaka")
            await page.locator("#contact-email").fill("hello@e2e.bd")
            await page.locator("#seo-title").fill("E2E Essentials Store")
            await page.getByRole("button", { name: "Save settings" }).click()
            await expectText(page, "Settings saved.")
            ctx.pass("store settings save through the UI")

            const settingsRows = await rig.query<{
              tagline: string
              contact_email: string
              seo_title: string
            }>(
              `select tagline, contact_email, seo_title
               from public.store_settings where store_id = $1`,
              [storeId],
            )
            ctx.check(
              "store settings are persisted",
              settingsRows[0]?.tagline === "Handmade in Dhaka" &&
                settingsRows[0]?.contact_email === "hello@e2e.bd" &&
                settingsRows[0]?.seo_title === "E2E Essentials Store",
              settingsRows,
            )

            // List shows it.
            await goto(page, `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores`)
            await expectHeading(page, "Stores")
            await expectText(page, "E2E Essentials")
            const listed = await page
              .locator(`a[href="/dashboard/${WORKSPACE_SLUG}/stores/${storeId}"]`)
              .count()
            ctx.check("stores list links to the new store", listed > 0, { listed })
          })
        },
      },

      // -------------------------------------------------------------------
      // 9. Products CRUD: create (BDT price, stock), edit, appears in list
      // -------------------------------------------------------------------
      {
        name: "9. Products create / edit / list",
        run: async (ctx) => {
          const storeId = state.createdStoreId
          if (!storeId) {
            ctx.fail("product flow has a store to work in", "flow 8 did not create a store")
            return
          }

          await withContext(rig, async (page) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              DEMO_EMAIL,
              DEMO_PASSWORD,
              `**/dashboard/${WORKSPACE_SLUG}`,
            )
            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores/${storeId}/product`,
            )
            await expectHeading(page, "Add your product")

            await fillHydrated(page, "#title", "E2E Kettle")
            await fillHydrated(page, "#price", "1250")
            await page
              .locator("label", { hasText: "Track quantity" })
              .getByRole("switch")
              .click()
            await fillHydrated(page, "#stockQuantity", "7")
            await page.locator('input[type="radio"][value="AVAILABLE"]').check()

            await Promise.all([
              page.waitForURL(
                /\/dashboard\/dhaka-threads\/stores\/[0-9a-f-]+(?:\?.*)?$/,
                { timeout: 45_000 },
              ),
              page.getByRole("button", { name: "Save product" }).click(),
            ])
            await expectText(page, "Product added successfully")
            ctx.pass("product creation redirects with a confirmation")

            const products = await rig.query<{
              title: string
              price_minor: number
              stock_quantity: number
              track_inventory: boolean
              availability: string
              currency: string
            }>(
              `select title, price_minor, stock_quantity, track_inventory,
                      availability::text as availability, currency
               from public.products where store_id = $1`,
              [storeId],
            )
            ctx.check(
              "product is persisted with BDT price, stock and availability",
              products[0]?.title === "E2E Kettle" &&
                products[0]?.price_minor === 125000 &&
                products[0]?.stock_quantity === 7 &&
                products[0]?.track_inventory === true &&
                products[0]?.availability === "AVAILABLE" &&
                products[0]?.currency === "BDT",
              products,
            )

            // Edit the product.
            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores/${storeId}/product`,
            )
            await expectHeading(page, "Edit product")
            await fillHydrated(page, "#title", "E2E Kettle Pro")
            await fillHydrated(page, "#price", "1350")
            await page.getByRole("button", { name: "Save product" }).click()
            await expectText(page, "Product saved")
            ctx.pass("product edit saves in place")

            const edited = await rig.query<{ title: string; price_minor: number }>(
              `select title, price_minor from public.products where store_id = $1`,
              [storeId],
            )
            ctx.check(
              "edited product title and price are persisted",
              edited[0]?.title === "E2E Kettle Pro" &&
                edited[0]?.price_minor === 135000,
              edited,
            )

            // Appears in the stores list with its product.
            await goto(page, `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores`)
            await expectText(page, "E2E Kettle Pro")
            await expectText(page, "৳1,350")
            ctx.pass("stores list shows the updated product and BDT price")

            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores/${storeId}`,
            )
            await expectHeading(page, "E2E Essentials")
            await expectText(page, "E2E Kettle Pro")
            await expectText(page, "৳1,350.00")
            ctx.pass("store detail shows the updated product")
          })
        },
      },

      // -------------------------------------------------------------------
      // 10. Landing page editor: edit section, save, publish, storefront
      // -------------------------------------------------------------------
      {
        name: "10. Page editor save + publish + storefront",
        run: async (ctx) => {
          const heading = `E2E Published Headline ${randomUUID().slice(0, 8)}`
          state.publishedHeading = heading

          await withContext(rig, async (page) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              DEMO_EMAIL,
              DEMO_PASSWORD,
              `**/dashboard/${WORKSPACE_SLUG}`,
            )
            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/stores/${rig.seed.storeId}/editor`,
            )
            await expectHeading(page, "Design your page")
            await page.locator("#field-heading").waitFor({
              state: "visible",
              timeout: 30_000,
            })
            const original = await page.locator("#field-heading").inputValue()
            ctx.check(
              "editor opens the seeded hero headline",
              original === "Noise Cancelling Headphones",
              original,
            )

            await page.locator("#field-heading").fill(heading)
            await expectText(page, "Unsaved changes", 5_000)
            await expectText(page, "All changes saved", 20_000)
            ctx.pass("section text edit autosaves the draft")

            await Promise.all([
              page.waitForURL(
                new RegExp(
                  `/dashboard/${WORKSPACE_SLUG}/stores/${rig.seed.storeId}(?:\\?.*)?$`,
                ),
                { timeout: 45_000 },
              ),
              page.getByRole("button", { name: "Publish changes" }).click(),
            ])
            await expectText(page, "Your store is live")
            ctx.pass("publish completes and returns to the store page")

            const publications = await rig.query<{ max_sequence: number }>(
              `select coalesce(max(sequence), 0)::int as max_sequence
               from public.publications where store_id = $1`,
              [rig.seed.storeId],
            )
            ctx.check(
              "publishing records a new publication version",
              (publications[0]?.max_sequence ?? 0) >= 2,
              publications,
            )

            // Verify the published storefront renders the new text.
            let rendered = false
            for (let attempt = 0; attempt < 3 && !rendered; attempt += 1) {
              await goto(page, rig.storefrontUrl)
              rendered = await page
                .getByText(heading)
                .first()
                .isVisible()
                .catch(() => false)
              if (!rendered) {
                await page.waitForTimeout(1000)
              }
            }
            ctx.check(
              "published storefront renders the edited section text",
              rendered,
              { url: page.url(), heading },
            )
          })
        },
      },

      // -------------------------------------------------------------------
      // 11. Team invitations: seeded invite + accept flow
      // -------------------------------------------------------------------
      {
        name: "11. Team invitation and accept flow",
        run: async (ctx) => {
          const inviteToken = generateToken()
          await insertInvitation(rig.db, {
            workspaceId: rig.seed.workspaceId,
            email: INVITEE_EMAIL,
            role: "STAFF",
            invitedBy: rig.seed.demoUserId,
            token: inviteToken,
          })

          await withContext(rig, async (inviterPage) => {
            await loginViaUi(
              inviterPage,
              rig.baseUrl,
              DEMO_EMAIL,
              DEMO_PASSWORD,
              `**/dashboard/${WORKSPACE_SLUG}`,
            )
            await goto(
              inviterPage,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}/team`,
            )
            await expectHeading(inviterPage, "Team")
            await expectText(inviterPage, INVITEE_EMAIL)
            ctx.pass("team page lists the seeded outstanding invitation")

            // Local deployment has no email provider: the form surfaces that
            // honestly and revokes the row instead of pretending it sent mail.
            await inviterPage.locator("#invite-email").fill("someone@bikry.bd")
            await inviterPage
              .getByRole("button", { name: "Send invitation" })
              .click()
            await expectText(
              inviterPage,
              "Email is not configured on this deployment, so the invitation could not be sent.",
            )
            ctx.pass("invite form reports the missing email provider honestly")

            ctx.skip(
              "invitation email delivery",
              "RESEND_API_KEY/EMAIL_SENDER are not configured locally; accept flow uses a seeded invitation token",
            )

            await withContext(rig, async (inviteePage) => {
              await loginViaUi(
                inviteePage,
                rig.baseUrl,
                INVITEE_EMAIL,
                INVITEE_PASSWORD,
                "**/onboarding",
              )

              await goto(
                inviteePage,
                `${rig.baseUrl}/accept-invitation?token=${encodeURIComponent(
                  inviteToken,
                )}`,
              )
              await expectText(inviteePage, /invited/i)
              await expectText(inviteePage, "Dhaka Threads")
              await expectText(inviteePage, "Staff")
              ctx.pass("accept-invitation page shows the workspace and role")

              await Promise.all([
                inviteePage.waitForURL(`**/dashboard/${WORKSPACE_SLUG}`, {
                  timeout: 45_000,
                }),
                inviteePage
                  .getByRole("button", { name: "Join Workspace" })
                  .click(),
              ])
              await expectHeading(inviteePage, "Dhaka Threads")
              ctx.pass("accepting the invitation joins the workspace")

              const membership = await rig.query<{
                role: string
                status: string
              }>(
                `select role::text as role, status::text as status
                 from public.workspace_memberships
                 where workspace_id = $1 and user_id = $2`,
                [rig.seed.workspaceId, inviteeUserId],
              )
              ctx.check(
                "accepted membership is persisted as active STAFF",
                membership[0]?.role === "STAFF" &&
                  membership[0]?.status === "ACTIVE",
                membership,
              )

              const invitation = await rig.query<{
                accepted_at: string | null
              }>(
                `select accepted_at::text as accepted_at
                 from public.workspace_invitations
                 where workspace_id = $1 and lower(email) = lower($2)`,
                [rig.seed.workspaceId, INVITEE_EMAIL],
              )
              ctx.check(
                "invitation is marked accepted",
                invitation[0]?.accepted_at !== null,
                invitation,
              )
            })

            await inviterPage.reload({ waitUntil: "load", timeout: 60_000 })
            await expectText(inviterPage, INVITEE_EMAIL)
            ctx.pass("team page shows the new member after acceptance")
          })
        },
      },

      // -------------------------------------------------------------------
      // 12. Account security page + logout/session revocation
      // -------------------------------------------------------------------
      {
        name: "12. Account security and logout",
        run: async (ctx) => {
          await withContext(rig, async (page, context) => {
            await loginViaUi(
              page,
              rig.baseUrl,
              DEMO_EMAIL,
              DEMO_PASSWORD,
              `**/dashboard/${WORKSPACE_SLUG}`,
            )

            await goto(page, `${rig.baseUrl}/account/security`)
            await expectHeading(page, "Account security")
            await expectText(page, "No authenticator is set up.")
            ctx.pass("account security page loads for the signed-in user")

            const cookiesBefore = await context.cookies(rig.baseUrl)
            const token = cookiesBefore.find(
              (cookie) => cookie.name === "bikry_session",
            )?.value

            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}`,
            )
            await Promise.all([
              page.waitForURL("**/login", { timeout: 45_000 }),
              page.getByRole("button", { name: "Sign out" }).click(),
            ])
            ctx.pass("sign out redirects to login")

            const cookiesAfter = await context.cookies(rig.baseUrl)
            ctx.check(
              "sign out clears the session cookie",
              !cookiesAfter.some(
                (cookie) =>
                  cookie.name === "bikry_session" && cookie.value.length > 0,
              ),
              cookiesAfter.map((cookie) => cookie.name),
            )

            if (token) {
              const sessionRows = await rig.query<{
                revoked_at: string | null
              }>(
                `select revoked_at::text as revoked_at
                 from public.auth_sessions where token_hash = $1`,
                [createHash("sha256").update(token).digest("hex")],
              )
              ctx.check(
                "server-side session is revoked after sign out",
                sessionRows[0]?.revoked_at !== null,
                sessionRows,
              )
            } else {
              ctx.fail("server-side session is revoked after sign out", "no cookie captured")
            }

            await goto(
              page,
              `${rig.baseUrl}/dashboard/${WORKSPACE_SLUG}`,
            )
            await page.waitForURL(/\/login/, { timeout: 45_000 })
            const headingVisible = await page
              .getByRole("heading", { name: "Dhaka Threads" })
              .isVisible()
              .catch(() => false)
            ctx.check(
              "protected page redirects to login after logout",
              page.url().includes("/login") && !headingVisible,
              page.url(),
            )
          })
        },
      },
    ]

    for (const flow of flows) {
      console.log(`\n=== FLOW ${flow.name} ===`)
      const ctx = createFlowStats(flow.name)
      try {
        await flow.run(ctx)
      } catch (error) {
        ctx.fail(
          "flow completed without throwing",
          error instanceof Error ? `${error.message}` : String(error),
        )
      }
      results.push(ctx)
      console.log(
        `[flow] ${flow.name}: PASS ${ctx.passed} FAIL ${ctx.failed} SKIP ${ctx.skipped}`,
      )
    }

    const totalPassed = results.reduce((sum, flow) => sum + flow.passed, 0)
    const totalFailed = results.reduce((sum, flow) => sum + flow.failed, 0)
    const totalSkipped = results.reduce((sum, flow) => sum + flow.skipped, 0)
    const failedFlows = results.filter((flow) => flow.failed > 0)

    console.log("\n=== E2E VISITOR/AUTH SUMMARY ===")
    for (const flow of results) {
      console.log(
        `${flow.failed > 0 ? "FAIL" : "PASS"}  ${flow.name} — pass=${flow.passed} fail=${flow.failed} skip=${flow.skipped}`,
      )
      for (const skip of flow.skips) {
        console.log(`      SKIP: ${skip}`)
      }
      for (const failure of flow.failures) {
        console.log(`      FAIL: ${failure}`)
      }
    }
    console.log(
      `TOTAL flows=${results.length} ${failedFlows.length > 0 ? "failed=" + failedFlows.length : "all-passed"} checks: pass=${totalPassed} fail=${totalFailed} skip=${totalSkipped}`,
    )

    if (totalFailed > 0) {
      process.exitCode = 1
    }
  } finally {
    await rig.stop()
  }
}

main().catch((error) => {
  console.error("[e2e] failed:", error)
  process.exit(1)
})
