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

  return value.toLocaleString("en-US")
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
