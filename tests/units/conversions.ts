/**
 * Conversion token encryption, matching-data normalization and the Meta adapter.
 *
 * Pure - no database, no network (the adapter's `fetch` is stubbed). These are
 * the parts where a mistake is either a leaked secret or an attribution error
 * nobody can see: a token that round-trips wrong is unusable, and a value sent
 * in minor units instead of major units is off by a factor of a hundred in the
 * merchant's ad reporting.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  decryptConversionToken,
  encryptConversionToken,
} from "../../lib/conversions/crypto.ts"
import { normalizePhone, normalizeText, sha256Hex } from "../../lib/conversions/hash.ts"
import { metaConversionProvider } from "../../lib/conversions/meta.ts"
import type { ConversionSend } from "../../lib/conversions/types.ts"

const { check, finish } = createChecker()

// A 32-byte key, base64, exactly as `openssl rand -base64 32` produces. Set
// before any call, because the module reads it per call rather than at import.
const KEY = Buffer.alloc(32, 7).toString("base64")

async function main() {
  // --- Token encryption ----------------------------------------------------

  process.env.CONVERSION_TOKEN_KEY = KEY

  const sealed = await encryptConversionToken("EAAG-secret-token-abcd")
  const opened = await decryptConversionToken(sealed.ciphertext)

  check(
    "a token round-trips through encryption",
    opened === "EAAG-secret-token-abcd",
    opened
  )

  check(
    "the hint reveals only the last characters",
    sealed.hint === "…abcd" && !sealed.ciphertext.includes("EAAG"),
    sealed.hint
  )

  check(
    "two encryptions of one token differ",
    (await encryptConversionToken("same")).ciphertext !==
      (await encryptConversionToken("same")).ciphertext
  )

  // A tampered ciphertext must fail authentication rather than decrypting to
  // something else - that is the whole point of AES-GCM here.
  const bytes = Buffer.from(sealed.ciphertext, "base64")
  bytes[bytes.length - 1] ^= 0xff

  let tamperedRejected = false
  try {
    await decryptConversionToken(bytes.toString("base64"))
  } catch {
    tamperedRejected = true
  }

  check("a tampered ciphertext is refused", tamperedRejected)

  // A different key must not open it either.
  process.env.CONVERSION_TOKEN_KEY = Buffer.alloc(32, 9).toString("base64")

  let wrongKeyRejected = false
  try {
    await decryptConversionToken(sealed.ciphertext)
  } catch {
    wrongKeyRejected = true
  }

  check("a token encrypted with another key is refused", wrongKeyRejected)

  process.env.CONVERSION_TOKEN_KEY = "not-a-valid-key"

  let badKeyRejected = false
  try {
    await encryptConversionToken("x")
  } catch {
    badKeyRejected = true
  }

  check("a key that is not 32 bytes is refused rather than used", badKeyRejected)

  delete process.env.CONVERSION_TOKEN_KEY

  let missingKeyRejected = false
  try {
    await encryptConversionToken("x")
  } catch {
    missingKeyRejected = true
  }

  check("a missing key fails loudly rather than silently", missingKeyRejected)

  // --- Normalization and hashing ------------------------------------------

  check(
    "text is trimmed and lower-cased",
    normalizeText("  Shopper@Example.COM  ") === "shopper@example.com"
  )

  check("an empty text field becomes null", normalizeText("   ") === null)

  check(
    "a phone keeps its digits only",
    normalizePhone("+880 (17) 1234-5678") === "8801712345678"
  )

  check("a phone with no digits becomes null", normalizePhone("n/a") === null)

  const digest = await sha256Hex("shopper@example.com")

  check(
    "a hash is lowercase hex of the right length",
    /^[0-9a-f]{64}$/.test(digest),
    digest
  )

  check(
    "hashing is stable",
    (await sha256Hex("shopper@example.com")) === digest
  )

  // --- The Meta adapter ----------------------------------------------------

  const calls: { url: string; body: Record<string, unknown> }[] = []
  const originalFetch = globalThis.fetch

  const event: ConversionSend = {
    eventId: "purchase:ord_abc123",
    name: "PURCHASE",
    occurredAt: new Date("2026-09-14T10:00:00.000Z"),
    sourceUrl: "https://shop.bikry.store/",
    valueMinor: 2500,
    currency: "BDT",
    orderId: "order-1",
    userData: {
      email: "Shopper@Example.com",
      phone: "+880 1712 345678",
      firstName: "Test",
      lastName: "Shopper",
      externalId: "customer-1",
    },
  }

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> })

    return new Response(
      JSON.stringify({ events_received: 1, fbtrace_id: "trace-1" }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }) as typeof fetch

  const sent = await metaConversionProvider.send(
    { pixelId: "1234567890", token: "EAAG-secret", testEventCode: null },
    event
  )

  const sentBody = calls[0]?.body as {
    data: {
      event_name: string
      event_time: number
      event_id: string
      action_source: string
      event_source_url: string
      user_data: Record<string, string[]>
      custom_data: Record<string, unknown>
    }[]
  }

  check("a successful send reports ok", sent.ok === true, sent)

  check(
    "the request goes to the pixel's events endpoint with the token",
    calls[0]?.url.includes("/1234567890/events") === true &&
      calls[0]?.url.includes("access_token=EAAG-secret") === true,
    calls[0]?.url
  )

  check(
    "the event name is Meta's, not ours",
    sentBody?.data[0]?.event_name === "Purchase",
    sentBody?.data[0]?.event_name
  )

  check(
    "the shared event id is sent unchanged",
    sentBody?.data[0]?.event_id === "purchase:ord_abc123",
    sentBody?.data[0]?.event_id
  )

  check(
    "the value is converted to major units",
    sentBody?.data[0]?.custom_data?.value === 25 &&
      sentBody?.data[0]?.custom_data?.currency === "BDT",
    sentBody?.data[0]?.custom_data
  )

  check(
    "the occurrent time is unix seconds",
    sentBody?.data[0]?.event_time === Math.floor(Date.parse("2026-09-14T10:00:00.000Z") / 1000),
    sentBody?.data[0]?.event_time
  )

  check(
    "the email is hashed, not sent raw",
    sentBody?.data[0]?.user_data?.em?.[0] === digest &&
      JSON.stringify(sentBody?.data[0]?.user_data).includes("Shopper@Example.com") === false,
    sentBody?.data[0]?.user_data
  )

  check(
    "the phone is hashed digits only",
    sentBody?.data[0]?.user_data?.ph?.[0] === (await sha256Hex("8801712345678")),
    sentBody?.data[0]?.user_data?.ph
  )

  check(
    "a test event code is included only when configured",
    sentBody && !("test_event_code" in (calls[0]?.body ?? {})),
    calls[0]?.body
  )

  await metaConversionProvider.send(
    { pixelId: "1234567890", token: "EAAG-secret", testEventCode: "TEST12345" },
    event
  )

  check(
    "a configured test event code is passed through",
    (calls[1]?.body as { test_event_code?: string })?.test_event_code === "TEST12345"
  )

  // A provider error must be reported without echoing the credential.
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: "Invalid OAuth access token" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    })) as typeof fetch

  const failed = await metaConversionProvider.send(
    { pixelId: "1234567890", token: "EAAG-secret", testEventCode: null },
    event
  )

  check(
    "a provider error is reported with Meta's own message",
    failed.ok === false && failed.error.includes("Invalid OAuth access token"),
    failed
  )

  check(
    "the token never appears in an error message",
    failed.ok === false && !failed.error.includes("EAAG-secret"),
    failed
  )

  globalThis.fetch = originalFetch

  finish("conversions")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
