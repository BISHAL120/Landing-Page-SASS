/**
 * Input-validation checks.
 *
 * Pure — no database, no network. These cover the guards that only exist in
 * TypeScript and therefore have no database constraint backing them up: the
 * redirect allow-list, outbound link schemes, slug suggestions and the money
 * ceiling. Each of these has failed in a way that was invisible from the UI at
 * some point in this project, so each gets a case that reproduces the failure.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  isSafeRelativePath,
  resolveRedirectTarget,
  resolveRequestOrigin,
} from "../../lib/auth/redirect.ts"
import { isSafeHref, toSafeHref } from "../../lib/sections/urls.ts"
import { suggestSlug } from "../../lib/workspaces/schema.ts"
import {
  MAX_PRODUCT_IMAGE_BYTES,
  effectiveImageLimit,
} from "../../lib/stores/images.ts"
import {
  productSchema,
  storeSubdomainSchema,
  toMinorUnits,
} from "../../lib/stores/schema.ts"

const { check, finish } = createChecker()

// ---------------------------------------------------------------------------
// Redirect targets
// ---------------------------------------------------------------------------
// `next=` comes straight from the query string, so anything not clearly a path
// on this site is an open redirect.

check("a path is accepted", isSafeRelativePath("/dashboard"))
check("a path with a query is accepted", isSafeRelativePath("/dashboard?tab=1"))
check("a protocol-relative URL is refused", !isSafeRelativePath("//evil.com"))
check("a backslash prefix is refused", !isSafeRelativePath("/\\evil.com"))
check(
  "a tab-hidden protocol-relative URL is refused",
  !isSafeRelativePath("/\t/evil.com")
)
check(
  "a newline-hidden protocol-relative URL is refused",
  !isSafeRelativePath("/\n/evil.com")
)
check("an absolute URL is refused", !isSafeRelativePath("https://evil.com"))
check("an empty value is refused", !isSafeRelativePath(""))
check("a non-slash value is refused", !isSafeRelativePath("dashboard"))

check(
  "resolving keeps same-origin paths",
  resolveRedirectTarget("/a?b=1", "https://app.test", "/fallback") ===
    "/a?b=1"
)
check(
  "resolving discards another origin",
  resolveRedirectTarget("https://evil.com", "https://app.test", "/fallback") ===
    "/fallback"
)
check(
  "resolving discards a protocol-relative value",
  resolveRedirectTarget("//evil.com", "https://app.test", "/fallback") ===
    "/fallback"
)

check(
  "configured site URL wins over the internal bind-address origin",
  resolveRequestOrigin({
    siteUrl: "https://app.test/",
    host: "0.0.0.0:3000",
    fallback: "http://0.0.0.0:3000",
  }) === "https://app.test"
)
check(
  "forwarded headers give the public origin when no site URL is configured",
  resolveRequestOrigin({
    forwardedHost: "app.test, proxy.internal",
    forwardedProto: "https",
    host: "0.0.0.0:3000",
    fallback: "http://0.0.0.0:3000",
  }) === "https://app.test"
)
check(
  "the host header is used when only it is available",
  resolveRequestOrigin({
    host: "localhost:45127",
    fallback: "http://0.0.0.0:45127",
  }) === "http://localhost:45127"
)
check(
  "an unreachable fallback stays the last resort",
  resolveRequestOrigin({ fallback: "http://0.0.0.0:45127" }) ===
    "http://0.0.0.0:45127"
)

// ---------------------------------------------------------------------------
// Outbound link schemes
// ---------------------------------------------------------------------------
// React refuses to render a `javascript:` URL, so a bad value does not execute
// — it produces a link that does nothing. These are the forms that would get
// there.

check("https is allowed", isSafeHref("https://example.com"))
check("http is allowed", isSafeHref("http://example.com"))
check("mailto is allowed", isSafeHref("mailto:hi@example.com"))
check("a site path is allowed", isSafeHref("/checkout"))
check("a fragment is allowed", isSafeHref("#pricing"))
check("an empty value is allowed", isSafeHref(""))
check("javascript: is refused", !isSafeHref("javascript:alert(1)"))
check("mixed-case javascript: is refused", !isSafeHref("JaVaScRiPt:alert(1)"))
check(
  "a newline-obfuscated javascript: is refused",
  !isSafeHref("java\nscript:alert(1)")
)
check("data: is refused", !isSafeHref("data:text/html,<script>"))
check("vbscript: is refused", !isSafeHref("vbscript:msgbox(1)"))
check(
  "a protocol-relative URL is refused",
  !isSafeHref("//evil.com/checkout")
)
check(
  "an unsafe value renders as an inert anchor",
  toSafeHref("javascript:alert(1)") === "#"
)
check(
  "a safe value renders unchanged",
  toSafeHref("https://example.com") === "https://example.com"
)

// ---------------------------------------------------------------------------
// Slug suggestions
// ---------------------------------------------------------------------------

check("accents are transliterated", suggestSlug("Café Noir") === "cafe-noir")

check(
  "a name with nothing transliterable still yields a valid slug",
  storeSubdomainSchema.safeParse(suggestSlug("日本語")).success
)
check(
  "a one-character name still yields a valid slug",
  storeSubdomainSchema.safeParse(suggestSlug("a")).success
)
check(
  "a name of punctuation still yields a valid slug",
  storeSubdomainSchema.safeParse(suggestSlug("!!!")).success
)

// ---------------------------------------------------------------------------
// Store addresses
// ---------------------------------------------------------------------------

check("a normal subdomain is accepted", storeSubdomainSchema.safeParse("sonic-one").success)
check(
  "a reserved subdomain is refused",
  !storeSubdomainSchema.safeParse("cdn").success
)
check(
  "another reserved subdomain is refused",
  !storeSubdomainSchema.safeParse("status").success
)
check("uppercase is refused", !storeSubdomainSchema.safeParse("Sonic").success)
check(
  "a trailing hyphen is refused",
  !storeSubdomainSchema.safeParse("sonic-").success
)
check("a two-character name is refused", !storeSubdomainSchema.safeParse("ab").success)

// ---------------------------------------------------------------------------
// Money and media limits
// ---------------------------------------------------------------------------

const baseProduct = {
  title: "Test product",
  summary: "",
  description: "",
  sku: "",
  price: 10,
  compareAtPrice: null,
  costPerItem: null,
  availability: "DRAFT" as const,
  trackInventory: false,
  stockQuantity: 0,
  lowStockThreshold: null,
  allowBackorder: false,
  requiresShipping: true,
  weightGrams: null,
  taxable: true,
  metaTitle: "",
  metaDescription: "",
  images: [],
  variants: [],
  addons: [],
}

check(
  "a huge price is refused before it reaches the integer column",
  !productSchema.safeParse({ ...baseProduct, price: 25_000_000 }).success
)
check(
  "a large but representable price is accepted",
  productSchema.safeParse({ ...baseProduct, price: 20_000_000 }).success
)
check(
  "the largest accepted price fits in 32-bit minor units",
  toMinorUnits(21_000_000) <= 2_147_483_647
)
check(
  "a struck-through price below the price is refused",
  !productSchema.safeParse({
    ...baseProduct,
    price: 100,
    compareAtPrice: 50,
  }).success
)
check(
  "a variant's struck-through price below its price is refused",
  !productSchema.safeParse({
    ...baseProduct,
    variants: [
      {
        name: "Large",
        sku: "",
        price: 100,
        compareAtPrice: 50,
        stockQuantity: 0,
        isActive: true,
      },
    ],
  }).success
)

check(
  "a plan limit above the platform ceiling is clamped",
  effectiveImageLimit(50 * 1024 * 1024) === MAX_PRODUCT_IMAGE_BYTES
)
check(
  "a tighter plan limit is kept",
  effectiveImageLimit(512 * 1024) === 512 * 1024
)
check(
  "an unlimited plan falls back to the platform ceiling",
  effectiveImageLimit(null) === MAX_PRODUCT_IMAGE_BYTES
)

finish("validation")
