/**
 * SOI-06 — publishing parity pure helpers (charter A20–A22).
 *
 * Covers the deterministic surface: CSV parsing and row mapping,
 * idempotency keys, collision detection, evergreen end
 * conditions, approval binding, and the timezone math the
 * calendar and queue slots stand on — including the
 * America/Chicago spring-forward gap, where a 02:30 wall time
 * does not exist and must resolve forward, never be guessed.
 */
import { describe, expect, it } from 'vitest'

import {
  approvalBindingCurrent,
  bulkBatchKey,
  bulkRowsFromCsv,
  bulkVariantKey,
  detectScheduleCollisions,
  evergreenSpawnDecision,
  isValidTimeZone,
  localDateKey,
  localTimeLabel,
  nextQueueSlot,
  parseQueueSlotConfig,
  parseSocialCsv,
  zonedTimeToUtc,
} from '../../src/modules/social/publishing'

describe('parseSocialCsv', () => {
  it('parses plain rows, quoted commas, escaped quotes and CRLF', () => {
    const rows = parseSocialCsv(
      'account,scheduled_for,text\r\n@a,2027-01-05T15:00:00Z,"Hello, ""world"""\r\n@b,2027-01-06T15:00:00Z,Plain\n',
    )
    expect(rows).toHaveLength(3)
    expect(rows[1]).toEqual(['@a', '2027-01-05T15:00:00Z', 'Hello, "world"'])
    expect(rows[2]).toEqual(['@b', '2027-01-06T15:00:00Z', 'Plain'])
  })

  it('strips a BOM and drops blank trailing lines', () => {
    expect(parseSocialCsv('\uFEFFa,b\n1,2\n\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })
})

describe('bulkRowsFromCsv', () => {
  it('maps rows by header name and defaults the timezone to UTC', () => {
    const { rows, errors } = bulkRowsFromCsv(
      'text,account,scheduled_for\n"One",@a,2027-01-05T15:00:00Z\n"Two",@b,2027-01-06T15:00:00Z',
    )
    expect(errors).toEqual([])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ rowNumber: 2, accountRef: '@a', timeZone: 'UTC' })
    expect(rows[1].rowNumber).toBe(3)
  })

  it('reports missing required columns as file-level errors', () => {
    const { rows, errors } = bulkRowsFromCsv('account,text\n@a,hi')
    expect(rows).toEqual([])
    expect(errors.join(' ')).toContain('scheduled_for')
  })

  it('keys are deterministic: same file and row, same variant key', () => {
    const csv = 'account,scheduled_for,text\n@a,2027-01-05T15:00:00Z,Hi'
    const batch = bulkBatchKey(csv)
    const { rows } = bulkRowsFromCsv(csv)
    expect(bulkBatchKey(csv)).toBe(batch)
    expect(bulkVariantKey(batch, rows[0])).toBe(bulkVariantKey(batch, rows[0]))
    expect(bulkVariantKey(batch, rows[0])).toContain(':2:@a')
  })
})

describe('detectScheduleCollisions', () => {
  it('flags same-account items within a minute, both ways', () => {
    const warnings = detectScheduleCollisions([
      { id: 'a', accountId: 'acc-1', scheduledFor: '2027-01-05T15:00:00.000Z' },
      { id: 'b', accountId: 'acc-1', scheduledFor: '2027-01-05T15:00:30.000Z' },
      { id: 'c', accountId: 'acc-2', scheduledFor: '2027-01-05T15:00:10.000Z' },
      { id: 'd', accountId: 'acc-1', scheduledFor: '2027-01-05T16:00:00.000Z' },
    ])
    expect(warnings.get('a')?.join(' ')).toContain('b')
    expect(warnings.get('b')?.join(' ')).toContain('a')
    expect(warnings.has('c')).toBe(false)
    expect(warnings.has('d')).toBe(false)
  })
})

describe('evergreenSpawnDecision', () => {
  const base = {
    scheduledFor: '2027-01-01T15:00:00.000Z',
    recurrenceIntervalDays: 7,
    recurrenceOccurrence: 1,
  }

  it('spawns the next occurrence anchored to the scheduled time', () => {
    expect(evergreenSpawnDecision(base)).toEqual({
      spawn: true,
      nextScheduledFor: '2027-01-08T15:00:00.000Z',
    })
  })

  it('stops at the max occurrence count', () => {
    expect(
      evergreenSpawnDecision({ ...base, recurrenceOccurrence: 3, recurrenceMaxOccurrences: 3 }),
    ).toEqual({ spawn: false, reason: 'max-occurrences' })
    expect(
      evergreenSpawnDecision({ ...base, recurrenceOccurrence: 2, recurrenceMaxOccurrences: 3 })
        .spawn,
    ).toBe(true)
  })

  it('stops when the next slot would pass the stop date', () => {
    expect(
      evergreenSpawnDecision({ ...base, recurrenceStopAt: '2027-01-05T00:00:00.000Z' }),
    ).toEqual({ spawn: false, reason: 'stop-date' })
    expect(
      evergreenSpawnDecision({ ...base, recurrenceStopAt: '2027-01-08T15:00:00.000Z' }).spawn,
    ).toBe(true)
  })

  it('never spawns without an interval', () => {
    expect(evergreenSpawnDecision({ scheduledFor: base.scheduledFor }).spawn).toBe(false)
  })
})

describe('approvalBindingCurrent', () => {
  it('passes a legacy approval with no snapshot', () => {
    expect(approvalBindingCurrent({ approvalHash: 'sha256:x', account: 'acc-1' })).toBe(true)
  })

  it('fails without an approval hash', () => {
    expect(approvalBindingCurrent({ account: 'acc-1' })).toBe(false)
  })

  it('fails when the target account changed after approval', () => {
    expect(
      approvalBindingCurrent({
        approvalHash: 'sha256:x',
        account: 'acc-2',
        approvedAccountId: 'acc-1',
      }),
    ).toBe(false)
  })

  it('fails when the placement changed after approval', () => {
    expect(
      approvalBindingCurrent({
        approvalHash: 'sha256:x',
        account: 'acc-1',
        approvedAccountId: 'acc-1',
        placement: 'profile-link',
        approvedPlacement: 'post-link',
      }),
    ).toBe(false)
    expect(
      approvalBindingCurrent({
        approvalHash: 'sha256:x',
        account: { id: 'acc-1' },
        approvedAccountId: 'acc-1',
        placement: 'post-link',
        approvedPlacement: 'post-link',
      }),
    ).toBe(true)
  })
})

describe('timezone helpers', () => {
  it('validates IANA zones', () => {
    expect(isValidTimeZone('America/Chicago')).toBe(true)
    expect(isValidTimeZone('Not/AZone')).toBe(false)
  })

  it('groups an instant by its local date, not its UTC date', () => {
    // 2027-01-05T02:30Z is still Jan 4 in Chicago.
    expect(localDateKey('2027-01-05T02:30:00.000Z', 'America/Chicago')).toBe('2027-01-04')
    expect(localDateKey('2027-01-05T02:30:00.000Z', 'UTC')).toBe('2027-01-05')
    expect(localTimeLabel('2027-01-05T02:30:00.000Z', 'America/Chicago')).toBe('20:30')
  })

  it('resolves a spring-forward gap wall time forward to a real instant', () => {
    // 2027-03-14 02:30 does not exist in America/Chicago (clocks
    // jump 02:00 → 03:00 CDT). The resolved instant must format
    // back to a wall time at or after the requested one.
    const utc = zonedTimeToUtc(
      { year: 2027, month: 3, day: 14, hour: 2, minute: 30 },
      'America/Chicago',
    )
    expect(localTimeLabel(utc.toISOString(), 'America/Chicago')).toBe('03:30')
    expect(localDateKey(utc.toISOString(), 'America/Chicago')).toBe('2027-03-14')
  })

  it('round-trips an ordinary wall time exactly', () => {
    const utc = zonedTimeToUtc(
      { year: 2027, month: 1, day: 5, hour: 9, minute: 15 },
      'America/Chicago',
    )
    expect(utc.toISOString()).toBe('2027-01-05T15:15:00.000Z')
    expect(localTimeLabel(utc.toISOString(), 'America/Chicago')).toBe('09:15')
  })
})

describe('queue slots', () => {
  const config = parseQueueSlotConfig({
    timeZone: 'America/Chicago',
    slots: [
      { weekday: 1, time: '09:00' }, // Monday
      { weekday: 3, time: '09:00' }, // Wednesday
    ],
  })

  it('validates the stored config shape', () => {
    expect(config).not.toBeNull()
    expect(parseQueueSlotConfig(null)).toBeNull()
    expect(
      parseQueueSlotConfig({ timeZone: 'Bogus/Zone', slots: [{ weekday: 1, time: '09:00' }] }),
    ).toBeNull()
    expect(
      parseQueueSlotConfig({ timeZone: 'UTC', slots: [{ weekday: 9, time: '09:00' }] }),
    ).toBeNull()
    expect(
      parseQueueSlotConfig({ timeZone: 'UTC', slots: [{ weekday: 1, time: '25:00' }] }),
    ).toBeNull()
  })

  it('finds the next slot strictly after now, in local wall time', () => {
    // Monday 2027-01-04 08:00 Chicago = 14:00Z; next slot is that
    // same morning 09:00 CST = 15:00Z.
    expect(nextQueueSlot(config!, '2027-01-04T14:00:00.000Z', [])).toBe('2027-01-04T15:00:00.000Z')
    // After Monday's slot, the next is Wednesday 09:00 CST.
    expect(nextQueueSlot(config!, '2027-01-04T15:00:00.000Z', [])).toBe('2027-01-06T15:00:00.000Z')
  })

  it('skips a taken slot for the next free one', () => {
    expect(nextQueueSlot(config!, '2027-01-04T14:00:00.000Z', ['2027-01-04T15:00:00.000Z'])).toBe(
      '2027-01-06T15:00:00.000Z',
    )
  })

  it('keeps wall time across the spring-forward transition', () => {
    const dstConfig = parseQueueSlotConfig({
      timeZone: 'America/Chicago',
      slots: [{ weekday: 1, time: '09:00' }],
    })
    // Monday 2027-03-15 is after the Mar 14 spring-forward: 09:00
    // CDT = 14:00Z (not the winter 15:00Z).
    expect(nextQueueSlot(dstConfig!, '2027-03-13T12:00:00.000Z', [])).toBe(
      '2027-03-15T14:00:00.000Z',
    )
  })
})
