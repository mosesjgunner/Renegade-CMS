/**
 * SOI-05 — business-hours / SLA math for the operations inbox
 * (charter §7 SOI-05; acceptance A17: "reopen, snooze, SLA and
 * business hours including DST tested").
 *
 * Pure functions over an explicit schedule value, so the exact
 * semantics are unit-testable without a database:
 *
 *   schedule = {
 *     timezone: 'America/Chicago',
 *     days: { '1': [{ start: '09:00', end: '17:00' }], ... },  // 0=Sunday
 *     holidays: ['2026-12-25'],                                 // local dates
 *   }
 *
 * All local-time conversion goes through Intl with the schedule's
 * IANA timezone, so DST transitions (spring forward / fall back)
 * are handled by the platform's tz database rather than by fixed
 * offsets. A window that falls inside a DST gap resolves to the
 * first valid instant after the gap; a window in the repeated hour
 * resolves to its first occurrence.
 *
 * No schedule (or an unusable one) means calendar time: business
 * minutes equal elapsed minutes. An install that enables team
 * features without configuring hours gets honest calendar SLAs,
 * never silently-zero ones.
 */

export type BusinessWindow = { start: string; end: string }
export type BusinessSchedule = {
  timezone: string
  days: Record<string, BusinessWindow[]>
  holidays?: string[]
}

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000
const MAX_SPAN_DAYS = 3700

const pad = (value: number): string => String(value).padStart(2, '0')

export const localDateKey = (year: number, month: number, day: number): string =>
  `${year}-${pad(month)}-${pad(day)}`

type LocalParts = {
  year: number
  month: number
  day: number
  weekday: number // 0 = Sunday
  hour: number
  minute: number
  second: number
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export function localParts(timezone: string, utcMs: number): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(utcMs))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
  }
}

/** Offset (local minus UTC) in ms for `timezone` at instant `utcMs`. */
export function timezoneOffsetMs(timezone: string, utcMs: number): number {
  const local = localParts(timezone, utcMs)
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  )
  return asUtc - Math.floor(utcMs / 1000) * 1000
}

/**
 * The UTC instant for a local wall-clock time in `timezone`.
 * Refines the offset twice, which converges for every real zone
 * (including across a DST transition adjacent to the target).
 */
export function localTimeToUtcMs(
  timezone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  const naive = Date.UTC(year, month - 1, day, hour, minute)
  let utc = naive - timezoneOffsetMs(timezone, naive)
  utc = naive - timezoneOffsetMs(timezone, utc)
  utc = naive - timezoneOffsetMs(timezone, utc)
  return utc
}

const parseClock = (value: string): { hour: number; minute: number } | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) return null
  return { hour, minute }
}

export function isUsableSchedule(schedule: BusinessSchedule | null | undefined): boolean {
  if (!schedule || typeof schedule !== 'object') return false
  if (typeof schedule.timezone !== 'string' || !schedule.timezone) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: schedule.timezone })
  } catch {
    return false
  }
  if (!schedule.days || typeof schedule.days !== 'object') return false
  return Object.values(schedule.days).some(
    (windows) =>
      Array.isArray(windows) &&
      windows.some((window) => parseClock(window?.start ?? '') && parseClock(window?.end ?? '')),
  )
}

/** Business windows (as UTC [startMs, endMs) pairs) for one local date. */
export function businessWindowsForLocalDate(
  schedule: BusinessSchedule,
  year: number,
  month: number,
  day: number,
  weekday: number,
): Array<{ startMs: number; endMs: number }> {
  const dateKey = localDateKey(year, month, day)
  if ((schedule.holidays ?? []).includes(dateKey)) return []
  const windows = schedule.days[String(weekday)] ?? []
  const result: Array<{ startMs: number; endMs: number }> = []
  for (const window of windows) {
    const start = parseClock(window.start ?? '')
    const end = parseClock(window.end ?? '')
    if (!start || !end) continue
    const startMs = localTimeToUtcMs(schedule.timezone, year, month, day, start.hour, start.minute)
    const endMs = localTimeToUtcMs(schedule.timezone, year, month, day, end.hour, end.minute)
    if (endMs > startMs) result.push({ startMs, endMs })
  }
  return result.sort((a, b) => a.startMs - b.startMs)
}

const shiftLocalDate = (
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number; weekday: number } => {
  const shifted = new Date(Date.UTC(year, month - 1, day) + deltaDays * DAY_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  }
}

/**
 * Business minutes between two instants. With no usable schedule
 * this is plain elapsed minutes (calendar SLA fallback).
 */
export function businessMinutesBetween(
  schedule: BusinessSchedule | null | undefined,
  fromMs: number,
  toMs: number,
): number {
  if (toMs <= fromMs) return 0
  if (!isUsableSchedule(schedule)) return Math.floor((toMs - fromMs) / MINUTE_MS)
  const usable = schedule as BusinessSchedule
  const fromLocal = localParts(usable.timezone, fromMs)
  let cursor = { year: fromLocal.year, month: fromLocal.month, day: fromLocal.day }
  let total = 0
  for (let dayIndex = 0; dayIndex < MAX_SPAN_DAYS; dayIndex += 1) {
    const weekdayProbe = new Date(Date.UTC(cursor.year, cursor.month - 1, cursor.day)).getUTCDay()
    const windows = businessWindowsForLocalDate(
      usable,
      cursor.year,
      cursor.month,
      cursor.day,
      weekdayProbe,
    )
    for (const window of windows) {
      const overlapStart = Math.max(window.startMs, fromMs)
      const overlapEnd = Math.min(window.endMs, toMs)
      if (overlapEnd > overlapStart) total += (overlapEnd - overlapStart) / MINUTE_MS
    }
    const next = shiftLocalDate(cursor.year, cursor.month, cursor.day, 1)
    const nextDayStartUtc = localTimeToUtcMs(usable.timezone, next.year, next.month, next.day, 0, 0)
    if (nextDayStartUtc >= toMs) break
    cursor = next
  }
  return Math.floor(total)
}

/**
 * The instant at which `budgetMinutes` of business time will have
 * elapsed starting at `startMs`. Calendar fallback when no usable
 * schedule exists.
 */
export function slaDueAtMs(
  schedule: BusinessSchedule | null | undefined,
  startMs: number,
  budgetMinutes: number,
): number {
  if (budgetMinutes <= 0) return startMs
  if (!isUsableSchedule(schedule)) return startMs + budgetMinutes * MINUTE_MS
  const usable = schedule as BusinessSchedule
  const startLocal = localParts(usable.timezone, startMs)
  let cursor = { year: startLocal.year, month: startLocal.month, day: startLocal.day }
  let remainingMs = budgetMinutes * MINUTE_MS
  let floor = startMs
  for (let dayIndex = 0; dayIndex < MAX_SPAN_DAYS; dayIndex += 1) {
    const weekdayProbe = new Date(Date.UTC(cursor.year, cursor.month - 1, cursor.day)).getUTCDay()
    const windows = businessWindowsForLocalDate(
      usable,
      cursor.year,
      cursor.month,
      cursor.day,
      weekdayProbe,
    )
    for (const window of windows) {
      const segmentStart = Math.max(window.startMs, floor)
      if (window.endMs <= segmentStart) continue
      const available = window.endMs - segmentStart
      if (available >= remainingMs) return segmentStart + remainingMs
      remainingMs -= available
    }
    const next = shiftLocalDate(cursor.year, cursor.month, cursor.day, 1)
    floor = localTimeToUtcMs(usable.timezone, next.year, next.month, next.day, 0, 0)
    cursor = next
  }
  return floor
}

/** True when the instant falls inside a configured business window. */
export function isBusinessTime(
  schedule: BusinessSchedule | null | undefined,
  atMs: number,
): boolean {
  if (!isUsableSchedule(schedule)) return true
  const usable = schedule as BusinessSchedule
  const local = localParts(usable.timezone, atMs)
  const windows = businessWindowsForLocalDate(
    usable,
    local.year,
    local.month,
    local.day,
    local.weekday,
  )
  return windows.some((window) => atMs >= window.startMs && atMs < window.endMs)
}

export type SlaPolicy = {
  firstResponse?: Record<string, number>
  resolution?: Record<string, number>
}

export type SlaAssessment = {
  firstResponseDueAt: string | null
  resolutionDueAt: string | null
  firstResponseBreached: boolean
  resolutionBreached: boolean
  businessMinutesOpen: number
}

/**
 * Assess a conversation against an SLA policy. `firstInboundAt` is
 * when the current open episode started (the conversation's last
 * inbound item); `firstOutboundAt` is the first staff reply after
 * it, when one exists. Breach is evaluated at `nowMs`.
 */
export function assessSla(
  schedule: BusinessSchedule | null | undefined,
  policy: SlaPolicy | null | undefined,
  input: {
    priority: string
    firstInboundAt: number | null
    firstOutboundAt: number | null
    resolvedAt: number | null
    nowMs: number
  },
): SlaAssessment {
  const empty: SlaAssessment = {
    firstResponseDueAt: null,
    resolutionDueAt: null,
    firstResponseBreached: false,
    resolutionBreached: false,
    businessMinutesOpen: 0,
  }
  if (!policy || input.firstInboundAt === null) return empty
  const firstBudget = policy.firstResponse?.[input.priority]
  const resolutionBudget = policy.resolution?.[input.priority]
  const firstResponseDueAt =
    typeof firstBudget === 'number'
      ? new Date(slaDueAtMs(schedule, input.firstInboundAt, firstBudget)).toISOString()
      : null
  const resolutionDueAt =
    typeof resolutionBudget === 'number'
      ? new Date(slaDueAtMs(schedule, input.firstInboundAt, resolutionBudget)).toISOString()
      : null
  const responseEnd = input.firstOutboundAt ?? input.nowMs
  const resolutionEnd = input.resolvedAt ?? input.nowMs
  return {
    firstResponseDueAt,
    resolutionDueAt,
    firstResponseBreached:
      firstResponseDueAt !== null && responseEnd > Date.parse(firstResponseDueAt),
    resolutionBreached: resolutionDueAt !== null && resolutionEnd > Date.parse(resolutionDueAt),
    businessMinutesOpen: businessMinutesBetween(schedule, input.firstInboundAt, input.nowMs),
  }
}
