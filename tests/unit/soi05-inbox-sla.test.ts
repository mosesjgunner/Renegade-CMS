/**
 * SOI-05 — business-hours / SLA math (acceptance A17: SLA and
 * business hours including DST).
 *
 * All instants are pinned in UTC against America/Chicago (CST =
 * UTC-6 in January, CDT = UTC-5 in summer; 2026 DST transitions:
 * spring forward Sun 2026-03-08, fall back Sun 2026-11-01).
 */
import { describe, expect, it } from 'vitest'

import {
  assessSla,
  businessMinutesBetween,
  isBusinessTime,
  localTimeToUtcMs,
  slaDueAtMs,
  type BusinessSchedule,
} from '../../src/modules/social/inbox-sla'

const WEEKDAYS: BusinessSchedule = {
  timezone: 'America/Chicago',
  days: {
    '1': [{ start: '09:00', end: '17:00' }],
    '2': [{ start: '09:00', end: '17:00' }],
    '3': [{ start: '09:00', end: '17:00' }],
    '4': [{ start: '09:00', end: '17:00' }],
    '5': [{ start: '09:00', end: '17:00' }],
  },
}

const ALL_DAYS: BusinessSchedule = {
  timezone: 'America/Chicago',
  days: Object.fromEntries(
    ['0', '1', '2', '3', '4', '5', '6'].map((day) => [day, [{ start: '09:00', end: '17:00' }]]),
  ),
}

const utc = (iso: string) => Date.parse(iso)

describe('businessMinutesBetween', () => {
  it('counts minutes inside one business window', () => {
    // Mon 2026-01-05 09:00 CST = 15:00Z; 10:00 CST = 16:00Z.
    expect(
      businessMinutesBetween(WEEKDAYS, utc('2026-01-05T15:00:00Z'), utc('2026-01-05T16:00:00Z')),
    ).toBe(60)
  })

  it('ignores time outside the window', () => {
    // 07:00–09:30 CST: only 09:00–09:30 counts.
    expect(
      businessMinutesBetween(WEEKDAYS, utc('2026-01-05T13:00:00Z'), utc('2026-01-05T15:30:00Z')),
    ).toBe(30)
  })

  it('skips the weekend', () => {
    // Fri 2026-01-02 16:00 CST = 22:00Z → Mon 2026-01-05 10:00 CST = 16:00Z.
    expect(
      businessMinutesBetween(WEEKDAYS, utc('2026-01-02T22:00:00Z'), utc('2026-01-05T16:00:00Z')),
    ).toBe(120)
  })

  it('skips holidays', () => {
    const withHoliday: BusinessSchedule = { ...WEEKDAYS, holidays: ['2026-01-05'] }
    // Fri 16:00 CST → Tue 2026-01-06 10:00 CST = 60 (Fri) + 0 (holiday Mon) + 60 (Tue).
    expect(
      businessMinutesBetween(withHoliday, utc('2026-01-02T22:00:00Z'), utc('2026-01-06T16:00:00Z')),
    ).toBe(120)
  })

  it('falls back to calendar minutes without a schedule', () => {
    expect(businessMinutesBetween(null, 0, 90 * 60_000)).toBe(90)
    expect(businessMinutesBetween(undefined, 0, 0)).toBe(0)
  })
})

describe('DST transitions', () => {
  it('spring forward: the 23-hour day still yields its full windows', () => {
    // Sat 2026-03-07 16:00 CST = 22:00Z → Sun 2026-03-08 10:00 CDT = 15:00Z.
    // Sat window contributes 60; Sun window (09:00–10:00 CDT) contributes 60.
    expect(
      businessMinutesBetween(ALL_DAYS, utc('2026-03-07T22:00:00Z'), utc('2026-03-08T15:00:00Z')),
    ).toBe(120)
  })

  it('fall back: the 25-hour day does not double-count the repeated hour', () => {
    // Sat 2026-10-31 16:00 CDT = 21:00Z → Sun 2026-11-01 10:00 CST = 16:00Z.
    expect(
      businessMinutesBetween(ALL_DAYS, utc('2026-10-31T21:00:00Z'), utc('2026-11-01T16:00:00Z')),
    ).toBe(120)
  })

  it('localTimeToUtcMs resolves both sides of the spring gap', () => {
    // 01:30 CST on 2026-03-08 = 07:30Z; 03:30 CDT = 08:30Z (02:30 never exists).
    expect(new Date(localTimeToUtcMs('America/Chicago', 2026, 3, 8, 1, 30)).toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    )
    expect(new Date(localTimeToUtcMs('America/Chicago', 2026, 3, 8, 3, 30)).toISOString()).toBe(
      '2026-03-08T08:30:00.000Z',
    )
  })
})

describe('slaDueAtMs', () => {
  it('lands inside the same window when the budget fits', () => {
    // Mon 09:00 CST + 120 business minutes = Mon 11:00 CST = 17:00Z.
    expect(new Date(slaDueAtMs(WEEKDAYS, utc('2026-01-05T15:00:00Z'), 120)).toISOString()).toBe(
      '2026-01-05T17:00:00.000Z',
    )
  })

  it('carries the remainder over the weekend', () => {
    // Fri 16:30 CST (22:30Z) + 60 = 30 min Friday + 30 min Monday 09:00 → Mon 09:30 CST = 15:30Z.
    expect(new Date(slaDueAtMs(WEEKDAYS, utc('2026-01-02T22:30:00Z'), 60)).toISOString()).toBe(
      '2026-01-05T15:30:00.000Z',
    )
  })

  it('starts counting at the next window when created after hours', () => {
    // Sat 12:00 CST + 60 → Mon 09:00 + 60 = Mon 10:00 CST = 16:00Z.
    expect(new Date(slaDueAtMs(WEEKDAYS, utc('2026-01-03T18:00:00Z'), 60)).toISOString()).toBe(
      '2026-01-05T16:00:00.000Z',
    )
  })
})

describe('isBusinessTime + assessSla', () => {
  it('knows business time', () => {
    expect(isBusinessTime(WEEKDAYS, utc('2026-01-05T15:00:00Z'))).toBe(true) // Mon 09:00 CST
    expect(isBusinessTime(WEEKDAYS, utc('2026-01-03T18:00:00Z'))).toBe(false) // Saturday
    expect(isBusinessTime(null, utc('2026-01-03T18:00:00Z'))).toBe(true) // no schedule = always
  })

  it('flags a first-response breach only after the due instant', () => {
    const start = utc('2026-01-05T15:00:00Z') // Mon 09:00 CST
    const policy = { firstResponse: { normal: 60 }, resolution: { normal: 480 } }
    const before = assessSla(WEEKDAYS, policy, {
      priority: 'normal',
      firstInboundAt: start,
      firstOutboundAt: null,
      resolvedAt: null,
      nowMs: utc('2026-01-05T15:30:00Z'),
    })
    expect(before.firstResponseBreached).toBe(false)
    expect(before.firstResponseDueAt).toBe('2026-01-05T16:00:00.000Z')
    const after = assessSla(WEEKDAYS, policy, {
      priority: 'normal',
      firstInboundAt: start,
      firstOutboundAt: null,
      resolvedAt: null,
      nowMs: utc('2026-01-05T17:30:00Z'),
    })
    expect(after.firstResponseBreached).toBe(true)
    expect(after.resolutionBreached).toBe(false)
  })

  it('a reply inside the budget clears the first-response breach', () => {
    const start = utc('2026-01-05T15:00:00Z')
    const assessed = assessSla(
      WEEKDAYS,
      { firstResponse: { high: 30 } },
      {
        priority: 'high',
        firstInboundAt: start,
        firstOutboundAt: utc('2026-01-05T15:15:00Z'),
        resolvedAt: null,
        nowMs: utc('2026-01-06T15:00:00Z'),
      },
    )
    expect(assessed.firstResponseBreached).toBe(false)
  })
})
