import { type StorefrontEventName } from "./names"

/**
 * The storefront's beacon.
 *
 * Everything in here is written on the assumption that analytics is the least
 * important thing happening on the page. Nothing throws, nothing is awaited by
 * the shopper, and a failure is silent - a storefront that shows an error
 * because a page view could not be recorded would be a worse product than one
 * with no analytics at all.
 *
 * Events are queued and sent as a batch: a landing page that emits a page view
 * and a checkout start should cost one request, not two.
 */

const ENDPOINT = "/api/v1/public/analytics/events"
const SESSION_STORAGE_KEY = "bikry_sid"
const CONSENT_COOKIE = "bikry_consent"
const FLUSH_DELAY_MS = 400
const MAX_BATCH = 25

type QueuedEvent = {
  name: StorefrontEventName
  dedupKey: string
  occurredAt: string
  path: string
}

let queue: QueuedEvent[] = []
let scheduled = false

function randomKey(): string {
  try {
    return crypto.randomUUID().replace(/-/g, "")
  } catch {
    // Older browsers without `randomUUID`. Still unique enough to dedupe a
    // retried beacon, which is all the key is for.
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
  }
}

/** An opaque per-tab id. Not a cookie, so it dies with the tab. */
function sessionKey(): string | undefined {
  try {
    const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY)

    if (existing) {
      return existing
    }

    const created = randomKey()
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, created)

    return created
  } catch {
    // Storage can be blocked outright. An event without a session is still a
    // page view.
    return undefined
  }
}

/**
 * The visitor's own consent choice, if anything has recorded one.
 *
 * Read from a cookie rather than decided here: the storefront has no consent
 * banner yet, so this is normally empty, and the store's own setting decides
 * what happens next. With the setting at REQUIRED the database drops these
 * events; at OPTIONAL it stores them with the consent state attached.
 */
function consentState(): Record<string, boolean> {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|; )${CONSENT_COOKIE}=([^;]*)`))

    if (!match?.[1]) {
      return {}
    }

    const parsed = JSON.parse(decodeURIComponent(match[1])) as unknown

    if (typeof parsed !== "object" || parsed === null) {
      return {}
    }

    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
        key,
        value === true,
      ])
    )
  } catch {
    return {}
  }
}

function flush(): void {
  scheduled = false

  if (queue.length === 0) {
    return
  }

  const events = queue
  queue = []

  const body = JSON.stringify({
    events,
    sessionKey: sessionKey(),
    consent: consentState(),
  })

  try {
    // `sendBeacon` is the only sender that survives the page being unloaded,
    // which is exactly when the last event of a visit happens.
    if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "application/json" }))) {
      return
    }
  } catch {
    // Fall through to fetch.
  }

  try {
    void fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => undefined)
  } catch {
    // Nothing left to try, and nothing worth telling the shopper about.
  }
}

export function trackStorefrontEvent(
  name: StorefrontEventName,
  path?: string
): void {
  if (typeof window === "undefined") {
    return
  }

  try {
    queue.push({
      name,
      dedupKey: randomKey(),
      occurredAt: new Date().toISOString(),
      path: path ?? `${window.location.pathname}${window.location.search}`,
    })

    // A batch that filled up should go now rather than wait, or the last events
    // of a long session would sit in memory until the next navigation.
    if (queue.length >= MAX_BATCH) {
      flush()
      return
    }

    if (!scheduled) {
      scheduled = true
      window.setTimeout(flush, FLUSH_DELAY_MS)
    }
  } catch {
    // Silently dropped.
  }
}

/** Sent on the way out, so a visit's last event is not lost to the unload. */
export function flushStorefrontEvents(): void {
  if (typeof window === "undefined") {
    return
  }

  try {
    if (queue.length > 0) {
      flush()
    }
  } catch {
    // Silently dropped.
  }
}
