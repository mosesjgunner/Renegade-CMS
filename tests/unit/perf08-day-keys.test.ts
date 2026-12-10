import { describe, expect, it } from 'vitest'

import { buildDayBuckets, dayKeyInZone, scheduleLocalInput } from '@/modules/calendar/day-keys'

/**
 * PERF-08 characterization: the cached-formatter day keys and the
 * bucketed grid lookup must agree with the pre-PERF-08 per-cell
 * algorithm (copied verbatim below) on every fixture — the fix is a
 * performance change, not a behavior change.
 */
function legacyDayKeyInZone(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(iso))
  } catch {
    return iso.slice(0, 10)
  }
}

function legacyScheduleLocalInput(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`
}

const ZONES = ['UTC', 'America/Chicago', 'America/New_York', 'Pacific/Auckland', 'Asia/Tokyo']
const INSTANTS = [
  '2026-01-15T11:00:00.000Z',
  '2026-03-08T06:59:00.000Z', // just before US spring-forward
  '2026-03-08T07:30:00.000Z', // just after US spring-forward
  '2026-11-01T05:30:00.000Z', // fall-back, first 00:30 in Chicago
  '2026-11-01T06:30:00.000Z', // fall-back, repeated 00:30 in Chicago
  '2026-06-30T23:59:59.000Z',
  '2026-07-01T00:00:01.000Z',
  '2026-12-31T18:00:00.000Z',
]

describe('PERF-08 calendar day keys', () => {
  it('dayKeyInZone matches the legacy per-call formatter on all fixtures', () => {
    for (const zone of ZONES) {
      for (const iso of INSTANTS) {
        expect(dayKeyInZone(iso, zone)).toBe(legacyDayKeyInZone(iso, zone))
      }
    }
  })

  it('scheduleLocalInput matches the legacy implementation', () => {
    for (const zone of ZONES) {
      for (const iso of INSTANTS) {
        expect(scheduleLocalInput(iso, zone)).toBe(legacyScheduleLocalInput(iso, zone))
      }
    }
  })

  it('falls back to the ISO date prefix for an invalid time zone', () => {
    expect(dayKeyInZone('2026-05-01T12:00:00.000Z', 'Not/AZone')).toBe('2026-05-01')
  })

  it('buildDayBuckets reproduces the legacy per-cell filter for every day key', () => {
    const entries = INSTANTS.map((startsAt, i) => ({ id: `e${i}`, startsAt }))
    entries.push({ id: 'no-start', startsAt: null as unknown as string })
    for (const zone of ZONES) {
      const buckets = buildDayBuckets(entries, zone)
      const keys = new Set(entries.map((e) => legacyDayKeyInZone(e.startsAt ?? '', zone)))
      keys.add('1999-01-01') // a day with no entries at all
      for (const dateStr of keys) {
        const legacy = entries.filter(
          (e) => e.startsAt && legacyDayKeyInZone(e.startsAt, zone) === dateStr,
        )
        expect(buckets.get(dateStr) ?? []).toEqual(legacy)
      }
      // Entries without a start instant are never bucketed.
      const allBucketed = [...buckets.values()].flat()
      expect(allBucketed.some((e) => e.id === 'no-start')).toBe(false)
    }
  })

  it('repeated dayKeyInZone calls with one zone reuse the cached formatter', () => {
    // Behavioral proxy for caching: results stay identical across
    // many calls (the construction count itself is benched in the
    // PERF-08 bench script).
    for (let i = 0; i < 50; i++) {
      expect(dayKeyInZone('2026-03-08T07:30:00.000Z', 'America/Chicago')).toBe('2026-03-08')
    }
  })
})
