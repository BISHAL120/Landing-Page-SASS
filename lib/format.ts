import { BD_LOCALE, BD_TIME_ZONE } from "@/lib/locale/bd"

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const

export function formatBytes(bytes: number | null): string {
  if (bytes === null) {
    return "Unlimited"
  }

  if (bytes === 0) {
    return "0 B"
  }

  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    BYTE_UNITS.length - 1
  )

  const value = bytes / 1024 ** exponent

  return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${BYTE_UNITS[exponent]}`
}

export function formatNumber(value: number | null): string {
  if (value === null) {
    return "Unlimited"
  }

  return value.toLocaleString(BD_LOCALE)
}

/**
 * A stored timestamp as a date, in the platform's locale and Bangladesh time.
 *
 * An explicit locale and time zone rather than the runtime default: these are
 * rendered on the server, and a date that changes shape between the server and
 * the browser is a hydration mismatch waiting to happen. Dhaka time makes a
 * UTC instant render as the local day a Bangladeshi merchant expects.
 */
export function formatDate(
  value: string | null,
  timeZone: string = BD_TIME_ZONE
): string {
  if (!value) {
    return "—"
  }

  return new Date(value).toLocaleDateString(BD_LOCALE, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  })
}

/** The same, with the time of day, also in Bangladesh time by default. */
export function formatDateTime(
  value: string | null,
  timeZone: string = BD_TIME_ZONE
): string {
  if (!value) {
    return "—"
  }

  return new Date(value).toLocaleString(BD_LOCALE, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  })
}

/**
 * Whether a stored timestamp is in the past.
 *
 * A helper rather than an inline comparison so the clock read happens outside a
 * component's render body — reading the clock during render is impure, and the
 * React lint rules reject it.
 */
export function isPast(value: string | null | undefined): boolean {
  if (!value) {
    return false
  }

  return new Date(value).getTime() < Date.now()
}

/**
 * Progress ratio for a usage meter.
 *
 * Returns 0 for an unlimited resource: there is no meaningful fraction of
 * infinity, and rendering a full bar would read as "nearly out of quota".
 */
export function usageRatio(used: number, limit: number | null): number {
  if (limit === null || limit <= 0) {
    return 0
  }

  return Math.min(used / limit, 1)
}
