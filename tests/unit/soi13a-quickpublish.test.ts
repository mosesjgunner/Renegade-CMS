import { describe, expect, it } from 'vitest'
import {
  WEEKLY_SLOT_PRESETS,
  assistedFeesAvoided,
  buildBatchExportManifest,
  planAssistedReminders,
  previewWeeklySlotAssignment,
  resolveZonedLocalTime,
  sessionCursor,
  weeklyBuckets,
  type BucketItem,
} from '../../src/modules/social/assisted-workbench'
import {
  estimateXApiCost,
  formatMicroUsd,
  pricingFreshness,
} from '../../src/modules/social/assisted-transport'
import type { SharePackage } from '../../src/modules/social/assisted-share-package'

/**
 * SOI-13A-U QuickPublish pure proofs: DST-explicit slot resolution,
 * weekly buckets (incl. due-for-confirmation honesty), the derived
 * session cursor, the deterministic reminder planner, integer
 * micro-unit money, pricing freshness labels and the batch manifest.
 */

describe('SOI-13A-U zoned time resolution', () => {
  it('resolves an ordinary time exactly', () => {
    const resolved = resolveZonedLocalTime({
      date: '2026-06-15',
      time: '10:00',
      timeZone: 'America/Chicago',
    })
    expect(resolved.resolution).toBe('exact')
    expect(resolved.instant.toISOString()).toBe('2026-06-15T15:00:00.000Z')
  })

  it('names the spring-forward gap and shifts forward', () => {
    const resolved = resolveZonedLocalTime({
      date: '2026-03-08',
      time: '02:30',
      timeZone: 'America/Chicago',
    })
    expect(resolved.resolution).toBe('gap-shifted')
    expect(resolved.wallTime).toBe('03:30')
    expect(resolved.instant.toISOString()).toBe('2026-03-08T08:30:00.000Z')
  })

  it('names the fall-back ambiguity and takes the first occurrence', () => {
    const resolved = resolveZonedLocalTime({
      date: '2026-11-01',
      time: '01:30',
      timeZone: 'America/Chicago',
    })
    expect(resolved.resolution).toBe('ambiguous-first')
    expect(resolved.instant.toISOString()).toBe('2026-11-01T06:30:00.000Z')
  })
})

describe('SOI-13A-U weekly slots', () => {
  it('assigns preset slots in order and rolls into the next week', () => {
    const preset = WEEKLY_SLOT_PRESETS.find((row) => row.id === 'mwf-1000')!
    const assignments = previewWeeklySlotAssignment({
      queueItemIds: ['a', 'b', 'c', 'd'],
      preset,
      weekStart: '2026-12-14',
      timeZone: 'UTC',
    })
    expect(assignments.map((row) => row.date)).toEqual([
      '2026-12-14',
      '2026-12-16',
      '2026-12-18',
      '2026-12-21',
    ])
    expect(assignments.every((row) => row.resolution === 'exact')).toBe(true)
    expect(assignments[0].instant).toBe('2026-12-14T10:00:00.000Z')
  })
})

describe('SOI-13A-U weekly buckets', () => {
  const now = new Date('2026-12-15T18:00:00Z')
  const todayStart = new Date('2026-12-15T00:00:00Z')
  const weekEnd = new Date('2026-12-22T00:00:00Z')
  const items: BucketItem[] = [
    {
      id: 'today',
      state: 'ready',
      requestedTime: '2026-12-15T10:00:00Z',
      reportedScheduleFor: null,
    },
    {
      id: 'week',
      state: 'ready',
      requestedTime: '2026-12-18T10:00:00Z',
      reportedScheduleFor: null,
    },
    {
      id: 'late',
      state: 'ready',
      requestedTime: '2026-12-14T10:00:00Z',
      reportedScheduleFor: null,
    },
    { id: 'review', state: 'needs-review', requestedTime: null, reportedScheduleFor: null },
    {
      id: 'due',
      state: 'reported-scheduled',
      requestedTime: '2026-12-15T09:00:00Z',
      reportedScheduleFor: '2026-12-15T12:00:00Z',
    },
    {
      id: 'done',
      state: 'reported-published',
      requestedTime: '2026-12-15T08:00:00Z',
      reportedScheduleFor: null,
    },
  ]

  it('classifies today / week / overdue / needs-review', () => {
    const buckets = weeklyBuckets(items, { now, todayStart, weekEnd })
    expect(buckets.today).toContain('today')
    expect(buckets.thisWeek).toContain('week')
    expect(buckets.overdue).toContain('late')
    expect(buckets.needsReview).toContain('review')
    expect(buckets.today).not.toContain('done')
  })

  it('U06: a reported-scheduled item reaching its time is due for confirmation — never published by time alone', () => {
    const buckets = weeklyBuckets(items, { now, todayStart, weekEnd })
    expect(buckets.dueForConfirmation).toEqual(['due'])
    expect(buckets.needsReview).toContain('due')
  })
})

describe('SOI-13A-U session cursor', () => {
  it('derives ready-before-deferred order from durable state; opened items are not cursor items', () => {
    const cursor = sessionCursor([
      {
        id: 'opened',
        state: 'opened',
        requestedTime: '2026-12-15T08:00:00Z',
        reportedScheduleFor: null,
      },
      {
        id: 'deferred',
        state: 'deferred',
        requestedTime: '2026-12-15T07:00:00Z',
        reportedScheduleFor: null,
      },
      {
        id: 'ready2',
        state: 'ready',
        requestedTime: '2026-12-15T09:00:00Z',
        reportedScheduleFor: null,
      },
      {
        id: 'ready1',
        state: 'ready',
        requestedTime: '2026-12-15T06:00:00Z',
        reportedScheduleFor: null,
      },
    ])
    expect(cursor.actionableIds).toEqual(['ready1', 'ready2', 'deferred'])
    expect(cursor.currentId).toBe('ready1')
    expect(cursor.total).toBe(3)
  })
})

describe('SOI-13A-U reminder planner', () => {
  const base: BucketItem[] = [
    { id: 'a', state: 'ready', requestedTime: '2026-12-20T15:00:00Z', reportedScheduleFor: null },
    {
      id: 'done',
      state: 'reported-published',
      requestedTime: '2026-12-20T15:00:00Z',
      reportedScheduleFor: null,
    },
  ]
  const now = new Date('2026-12-15T12:00:00Z')

  it('is opt-in only and suppresses completed items', () => {
    expect(planAssistedReminders(base, { now, timeZone: 'UTC', optIn: false })).toEqual([])
    const planned = planAssistedReminders(base, { now, timeZone: 'UTC', optIn: true })
    expect(planned.every((row) => row.queueItemId === 'a')).toBe(true)
    expect(planned.map((row) => row.kind)).toEqual(['prep', 'due'])
  })

  it('produces deterministic idempotency keys across runs (restart-safe)', () => {
    const first = planAssistedReminders(base, { now, timeZone: 'UTC', optIn: true })
    const second = planAssistedReminders(base, { now, timeZone: 'UTC', optIn: true })
    expect(second.map((row) => row.key)).toEqual(first.map((row) => row.key))
  })

  it('shifts a due reminder out of quiet hours', () => {
    const late: BucketItem[] = [
      {
        id: 'late',
        state: 'ready',
        requestedTime: '2026-12-20T04:00:00Z',
        reportedScheduleFor: null,
      },
    ]
    // 04:00Z = 22:00 Chicago (CST) — inside the default 22:00–07:00 quiet window.
    const planned = planAssistedReminders(late, {
      now,
      timeZone: 'America/Chicago',
      optIn: true,
    })
    const due = planned.find((row) => row.kind === 'due')!
    expect(due.fireAt).toBe('2026-12-20T13:00:00.000Z')
  })
})

describe('SOI-13A-U money + pricing transparency', () => {
  it('accumulates estimates in exact integer micro-units', () => {
    let micro = 0
    for (let i = 0; i < 100; i++) micro += estimateXApiCost({ action: 'post' }).estimatedMicroUsd
    expect(micro).toBe(1_500_000)
    expect(estimateXApiCost({ action: 'post', hasUrl: true, count: 3 }).estimatedMicroUsd).toBe(
      600_000,
    )
    expect(formatMicroUsd(600_000)).toBe('$0.60')
    expect(formatMicroUsd(2_600_000)).toBe('$2.60')
  })

  it('labels pricing current near the checked date and stale later', () => {
    expect(pricingFreshness(new Date('2026-12-20T00:00:00Z')).state).toBe('current')
    const stale = pricingFreshness(new Date('2027-02-01T00:00:00Z'))
    expect(stale.state).toBe('stale')
    expect(stale.source).toContain('docs.x.com')
  })

  it('fees-avoided is an integer micro total with an illustrative label', () => {
    const avoided = assistedFeesAvoided({
      posts: [{ hasUrl: true }, { hasUrl: true }, { hasUrl: false }],
    })
    expect(avoided.microUsd).toBe(415_000)
    expect(avoided.label).toMatch(/Illustrative/)
  })
})

describe('SOI-13A-U batch export manifest', () => {
  it('numbers items, carries checksums and intended local times, and contains no secret material', () => {
    const pkg: SharePackage = {
      variantId: 'v1',
      approvedRevision: 'hash',
      destinationUrl: 'https://example.com/story',
      caption: 'A story',
      completeText: 'A story https://example.com/story',
      assets: [
        {
          mediaId: 'm1',
          mime: 'image/jpeg',
          filename: 'cover.jpg',
          checksum: 'abc123',
          altText: 'Cover',
        },
      ],
      weightedLength: 42,
      weightedLimit: 280,
    }
    const manifest = buildBatchExportManifest([
      {
        queueItemId: 'q1',
        intendedHandle: '@renegade',
        requestedTime: '2026-12-16T16:00:00.000Z',
        timeZone: 'America/Chicago',
        pkg,
      },
    ])
    expect(manifest.items[0].captionFile).toBe('01-caption.txt')
    expect(manifest.items[0].media[0].file).toBe('01-cover.jpg')
    expect(manifest.items[0].media[0].checksum).toBe('abc123')
    expect(JSON.stringify(manifest)).not.toMatch(/access_token|api_key|secret/i)
  })
})
