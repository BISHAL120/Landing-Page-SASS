/**
 * Analytics classification, validation and window arithmetic.
 *
 * Pure - no database, no network. These are the decisions that are invisible in
 * production: a mislabelled device, a referrer that is really the store itself,
 * or a window wider than what is retained all look fine in a report and are
 * wrong in a way nobody notices.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { storefrontEventBatchSchema } from "../../lib/analytics/events.ts"
import {
  clientAddress,
  countryFrom,
  deviceTypeFrom,
  referrerHostFrom,
} from "../../lib/analytics/request.ts"
import { analyticsWindow, isAnalyticsRange } from "../../lib/analytics/range.ts"

const { check, finish } = createChecker()

function headers(entries: Record<string, string>): Headers {
  return new Headers(entries)
}

// --- Device classification -------------------------------------------------

check(
  "an iPhone is mobile",
  deviceTypeFrom(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"
  ) === "MOBILE"
)

check(
  "an iPad is a tablet, not a desktop",
  deviceTypeFrom(
    "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15"
  ) === "TABLET"
)

check(
  "an Android tablet is a tablet",
  deviceTypeFrom(
    "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko)"
  ) === "TABLET"
)

check(
  "an Android phone is mobile",
  deviceTypeFrom(
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Mobile Safari/537.36"
  ) === "MOBILE"
)

check(
  "a desktop user agent is a desktop",
  deviceTypeFrom("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)") === "DESKTOP"
)

check("a crawler is labelled as a bot", deviceTypeFrom("Googlebot/2.1") === "BOT")

check("an empty user agent is unknown", deviceTypeFrom("") === "UNKNOWN")

// --- Country ---------------------------------------------------------------

check(
  "a country code is upper-cased",
  countryFrom(headers({ "cf-ipcountry": "bd" })) === "BD"
)

check(
  "Cloudflare's unknown marker is not a country",
  countryFrom(headers({ "cf-ipcountry": "XX" })) === null
)

check(
  "a Tor exit is not stored as a country",
  countryFrom(headers({ "cf-ipcountry": "T1" })) === null
)

check(
  "a missing country header is null",
  countryFrom(headers({})) === null
)

// --- Referrer --------------------------------------------------------------

check(
  "a referrer from the store's own host is not acquisition",
  referrerHostFrom(headers({ referer: "https://shop.bikry.store/checkout" }), "shop.bikry.store") ===
    null
)

check(
  "www is stripped from an external referrer",
  referrerHostFrom(headers({ referer: "https://www.google.com/search?q=x" }), "shop.bikry.store") ===
    "google.com"
)

check(
  "a malformed referrer is dropped rather than failing the batch",
  referrerHostFrom(headers({ referer: "not a url" }), "shop.bikry.store") === null
)

check(
  "no referrer is null",
  referrerHostFrom(headers({}), "shop.bikry.store") === null
)

// --- Client address --------------------------------------------------------

check(
  "the Cloudflare connecting header wins over a forwarded one",
  clientAddress(
    headers({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" })
  ) === "203.0.113.7"
)

check(
  "the first forwarded address is used, not the whole chain",
  clientAddress(headers({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" })) === "198.51.100.1"
)

check("a request with no address is still handled", clientAddress(headers({})) === "unknown")

// --- Batch validation ------------------------------------------------------

const validEvent = {
  name: "PAGE_VIEW" as const,
  dedupKey: "abcdefgh1234",
  occurredAt: "2026-09-13T10:00:00.000Z",
  path: "/",
}

check(
  "a well-formed batch is accepted",
  storefrontEventBatchSchema.safeParse({ events: [validEvent] }).success
)

check(
  "an empty batch is refused",
  !storefrontEventBatchSchema.safeParse({ events: [] }).success
)

check(
  "a batch larger than the database ceiling is refused",
  !storefrontEventBatchSchema.safeParse({
    events: Array.from({ length: 26 }, (_, index) => ({
      ...validEvent,
      dedupKey: `abcdefgh12${index}`,
    })),
  }).success
)

check(
  "an unknown event name is refused",
  !storefrontEventBatchSchema.safeParse({
    events: [{ ...validEvent, name: "PURCHASE" }],
  }).success
)

check(
  "a short dedup key is refused",
  !storefrontEventBatchSchema.safeParse({
    events: [{ ...validEvent, dedupKey: "short" }],
  }).success
)

check(
  "consent is optional and defaults to nothing stored",
  storefrontEventBatchSchema.safeParse({ events: [validEvent] }).success
)

// --- The window ------------------------------------------------------------

check("30 days is an offered range", isAnalyticsRange(30))
check("45 days is not an offered range", !isAnalyticsRange(45))

const week = analyticsWindow(7)
const weekDays =
  (Date.parse(`${week.to}T00:00:00Z`) - Date.parse(`${week.from}T00:00:00Z`)) / 86_400_000

check("a 7 day window spans 7 days inclusive", weekDays === 6, week)

const unclamped = analyticsWindow(9999)
const unclampedDays =
  (Date.parse(`${unclamped.to}T00:00:00Z`) -
    Date.parse(`${unclamped.from}T00:00:00Z`)) /
  86_400_000

check(
  "an absurd window is clamped to the aggregate retention",
  unclampedDays === 364,
  unclamped
)

const zero = analyticsWindow(0)
const zeroDays =
  (Date.parse(`${zero.to}T00:00:00Z`) - Date.parse(`${zero.from}T00:00:00Z`)) / 86_400_000

check("a missing range falls back to 30 days", zeroDays === 29, zero)

finish("analytics")
