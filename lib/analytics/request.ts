/**
 * The request-derived half of an event.
 *
 * Everything here comes from headers, never from the body: a browser can send
 * whatever it likes in a payload, so the device, the country and the referrer
 * are read from what the edge already told us. The one exception is consent,
 * which only the client can know and is therefore validated rather than derived.
 */

/** The visitor's address, as the platform reports it. */
export function clientAddress(headers: Headers): string {
  // Cloudflare sets this to the real client address and it cannot be spoofed
  // when the request arrives through the edge. The forwarded header is the
  // fallback for local development, where there is no edge.
  const connecting = headers.get("cf-connecting-ip")?.trim()

  if (connecting) {
    return connecting
  }

  const forwarded = headers.get("x-forwarded-for") ?? ""

  return forwarded.split(",")[0]?.trim() || "unknown"
}

export type DeviceType = "DESKTOP" | "TABLET" | "MOBILE" | "BOT" | "UNKNOWN"

/**
 * A coarse device class.
 *
 * Coarse on purpose: the exact model is not something analytics needs, and every
 * extra field is another thing to justify retaining. Bots are labelled rather
 * than dropped, so a merchant can see that a spike was not people.
 */
export function deviceTypeFrom(userAgent: string): DeviceType {
  if (!userAgent) {
    return "UNKNOWN"
  }

  if (/bot|crawler|spider|crawling|headless|curl|wget|python-requests|axios/i.test(userAgent)) {
    return "BOT"
  }

  // Tablets first: an iPad reports "Macintosh" in recent versions and would
  // otherwise be counted as a desktop.
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(userAgent)) {
    return "TABLET"
  }

  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(userAgent)) {
    return "MOBILE"
  }

  return "DESKTOP"
}

/** The two-letter country Cloudflare resolved, or null when it did not. */
export function countryFrom(headers: Headers): string | null {
  const country = headers.get("cf-ipcountry")?.trim().toUpperCase() ?? ""

  // XX is Cloudflare's "unknown"; T1 is a Tor exit. Neither is a country, and
  // storing them as one would put a fake entry at the top of a report.
  if (!/^[A-Z]{2}$/.test(country) || country === "XX" || country === "T1") {
    return null
  }

  return country
}

/**
 * The referring host, or null when there is nothing useful to record.
 *
 * A referrer from the store's own host is navigation within the site, not
 * acquisition, and counting it as a source would make every store's biggest
 * traffic source itself.
 */
export function referrerHostFrom(headers: Headers, requestHost: string): string | null {
  const referer = headers.get("referer")

  if (!referer) {
    return null
  }

  try {
    const host = new URL(referer).hostname.toLowerCase().replace(/^www\./, "")

    if (!host || host === requestHost.toLowerCase().replace(/^www\./, "")) {
      return null
    }

    return host
  } catch {
    // A malformed Referer is not worth failing a beacon over.
    return null
  }
}
