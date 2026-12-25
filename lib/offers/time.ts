import { BD_TIME_ZONE } from "@/lib/locale/bd"

/**
 * Bangladesh is a fixed UTC+06:00 with no daylight saving, so converting a
 * merchant's Asia/Dhaka wall-clock input needs no time zone database and stays
 * deterministic in tests and on the server.
 */
export const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  if (hour > 23 || minute > 59 || second > 59) return false

  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second))

  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second
  )
}

/**
 * Parses `YYYY-MM-DDTHH:mm` (what `<input type="datetime-local">` submits) as
 * Asia/Dhaka wall-clock time and returns the UTC instant ISO string.
 */
export function dhakaLocalToIso(value: string): string | null {
  const match = LOCAL_DATE_TIME.exec(value.trim())

  if (!match) {
    return null
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0

  if (!isValidCalendarDate(year, month, day, hour, minute, second)) {
    return null
  }

  const utc = Date.UTC(year, month - 1, day, hour, minute, second) - DHAKA_OFFSET_MS

  return new Date(utc).toISOString()
}

/** Parses a Dhaka local datetime string to a Date, or null when invalid. */
export function parseDhakaLocal(value: string): Date | null {
  const iso = dhakaLocalToIso(value)

  return iso ? new Date(iso) : null
}

/** Formats an instant as `YYYY-MM-DDTHH:mm` in Asia/Dhaka for the editor. */
export function isoToDhakaLocal(value: string | null): string {
  if (!value) {
    return ""
  }

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return ""
  }

  const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS)

  const pad = (part: number) => String(part).padStart(2, "0")

  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
}

export type CountdownRemaining = {
  expired: boolean
  days: number
  hours: number
  minutes: number
  seconds: number
}

/** Remaining parts of a countdown at `nowMs`; clamped at zero once expired. */
export function countdownRemaining(
  endsAtMs: number,
  nowMs: number
): CountdownRemaining {
  const remaining = endsAtMs - nowMs

  if (remaining <= 0) {
    return { expired: true, days: 0, hours: 0, minutes: 0, seconds: 0 }
  }

  const totalSeconds = Math.floor(remaining / 1000)
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  return { expired: false, days, hours, minutes, seconds }
}

export function formatCountdownParts(remaining: CountdownRemaining): string {
  if (remaining.expired) {
    return "Ended"
  }

  const pad = (part: number) => String(part).padStart(2, "0")

  return `${remaining.days}d ${pad(remaining.hours)}h ${pad(remaining.minutes)}m ${pad(remaining.seconds)}s`
}

export function dhakaTimeZone(): string {
  return BD_TIME_ZONE
}
