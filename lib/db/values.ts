/**
 * Normalisers for values that differ between PostgREST JSON responses and the
 * `pg` driver.
 *
 * PostgREST serialises timestamps as ISO strings and `bigint` as a JSON number.
 * `pg` returns `Date` instances for timestamps and strings for `bigint`, while
 * PGlite differs again. Domain code keeps the old string/number shapes, so every
 * read boundary passes values through these helpers.
 */

export function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString()
  }

  if (typeof value === "string") {
    return value
  }

  return String(value ?? "")
}

export function toIsoStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null
  }

  return toIsoString(value)
}

export function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }

  if (typeof value === "bigint") {
    return Number(value)
  }

  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }

  return null
}
