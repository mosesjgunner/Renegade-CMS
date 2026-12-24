/**
 * SOI-09 — analytics, benchmarking and decision support: unit
 * proof for the honesty core (charter §7 SOI-09; gates A30–A33).
 *
 * - the support matrix takes only the metrics each adapter
 *   genuinely returns (LinkedIn reach is an alias, Pinterest's
 *   mis-maps are excluded, Threads views are not relabeled),
 *   and the poll planner never plans a network with no adapter —
 *   X stays off until the owner records a hard cap;
 * - the Discord/Telegram adapters no longer carry a
 *   fetchAnalytics stub at all (a stub zero is a lie);
 * - care fixtures reproduce known values with numerator,
 *   denominator, exclusions and sample printed (A31), and an
 *   empty denominator reads insufficient/unavailable, never 0;
 * - recommendations shrink small samples, label sparse buckets
 *   insufficient and withhold the pick (A33);
 * - the CSV export keeps unavailable cells empty with their
 *   reason — never a fabricated 0 — and reach is labeled as a
 *   per-post sum, not unique people (A30).
 */
import { describe, expect, it } from 'vitest'

import { DiscordAdapter } from '../../src/modules/social/adapters/discord'
import { TelegramAdapter } from '../../src/modules/social/adapters/telegram'
import {
  ANALYTICS_SUPPORT,
  analyticsSupportFor,
  isAnalyticsPlannable,
  planAnalyticsPolls,
} from '../../src/modules/social/analytics-ingest'
import {
  analyticsReportToCsv,
  buildPublishTimeRecommendations,
  computeCareMetrics,
  type AnalyticsReport,
} from '../../src/modules/social/analytics-report'

describe('SOI-09 — support matrix honesty', () => {
  it('takes only genuinely-returned metrics per network', () => {
    expect(ANALYTICS_SUPPORT.facebook!.metrics).toEqual(['impressions', 'reach', 'clicks', 'likes'])
    expect(ANALYTICS_SUPPORT.instagram!.metrics).toContain('saves')
    expect(ANALYTICS_SUPPORT.instagram!.metrics).not.toContain('clicks')
    // LinkedIn reach is the uniqueImpressions number aliased — not a distinct metric.
    expect(ANALYTICS_SUPPORT.linkedin!.metrics).toContain('impressions')
    expect(ANALYTICS_SUPPORT.linkedin!.metrics).not.toContain('reach')
    // Pinterest: only IMPRESSION / OUTBOUND_CLICK / SAVE — not the PIN_CLICK→likes or SAVE→shares mis-maps.
    expect(ANALYTICS_SUPPORT.pinterest!.metrics).toEqual(['impressions', 'clicks', 'saves'])
    // Threads: views only — never relabeled impressions/reach.
    expect(ANALYTICS_SUPPORT.threads!.metrics).toEqual(['views', 'likes', 'comments', 'shares'])
    expect(ANALYTICS_SUPPORT.bluesky!.metrics).toEqual(['likes', 'comments', 'shares'])
    expect(ANALYTICS_SUPPORT.mastodon!.metrics).toEqual(['likes', 'comments', 'shares'])
  })

  it('marks adapter-less networks unplannable and X cap-gated', () => {
    for (const network of ['tiktok', 'youtube', 'discord', 'telegram', 'x'])
      expect(isAnalyticsPlannable(network)).toBe(false)
    expect(analyticsSupportFor('x').requiresOwnerCap).toBe(true)
    expect(analyticsSupportFor('nonsense-network').metrics).toEqual([])
  })

  it('planner plans only adapter-supported accounts and names every skip reason', () => {
    const plans = planAnalyticsPolls({
      accounts: [
        { id: 'a1', network: 'facebook', siteId: 's1' },
        { id: 'a2', network: 'x', siteId: 's1' },
        { id: 'a3', network: 'tiktok', siteId: 's1' },
        { id: 'a4', network: 'discord', siteId: 's1' },
      ],
      settingsBySite: new Map([['s1', { xReadCapUsd: null }]]),
    })
    expect(plans.find((plan) => plan.accountId === 'a1')?.action).toBe('poll')
    const x = plans.find((plan) => plan.accountId === 'a2')!
    expect(x.action).toBe('skip')
    expect(x.reason).toContain('owner-cap-required')
    expect(plans.find((plan) => plan.accountId === 'a3')?.reason).toContain('no-adapter')
    expect(plans.find((plan) => plan.accountId === 'a4')?.reason).toContain('no-adapter')
  })

  it('planner keeps X unplanned even with a cap — there is no adapter', () => {
    const plans = planAnalyticsPolls({
      accounts: [{ id: 'a2', network: 'x', siteId: 's1' }],
      settingsBySite: new Map([['s1', { xReadCapUsd: 25 }]]),
    })
    expect(plans[0]!.action).toBe('skip')
    expect(plans[0]!.reason).toContain('no-adapter')
  })

  it('discord and telegram adapters carry no fetchAnalytics stub anymore', () => {
    expect(
      (new DiscordAdapter() as unknown as Record<string, unknown>).fetchAnalytics,
    ).toBeUndefined()
    expect(
      (new TelegramAdapter() as unknown as Record<string, unknown>).fetchAnalytics,
    ).toBeUndefined()
  })
})

const WINDOW = { start: '2026-12-14T00:00:00.000Z', end: '2026-12-21T00:00:00.000Z' }
const NOW = new Date('2026-12-21T00:00:00.000Z')

describe('SOI-09 — care fixtures (A31)', () => {
  const conversations = [
    { id: 'c1', status: 'resolved', priority: 'normal', lastInboundAt: '2026-12-15T10:00:00.000Z' },
    { id: 'c2', status: 'open', priority: 'high', lastInboundAt: '2026-12-20T00:00:00.000Z' },
    { id: 'c3', status: 'resolved', priority: 'normal', lastInboundAt: '2026-12-16T09:00:00.000Z' },
  ]
  const items = [
    // c1: inbound 10:00, reply 10:30 (30 min), plus a staff note and a deleted + a removed item.
    { conversationId: 'c1', direction: 'inbound', remoteAt: '2026-12-15T10:00:00.000Z' },
    { conversationId: 'c1', direction: 'outbound', remoteAt: '2026-12-15T10:30:00.000Z' },
    { conversationId: 'c1', direction: 'note', remoteAt: '2026-12-15T10:05:00.000Z' },
    {
      conversationId: 'c1',
      direction: 'inbound',
      remoteAt: '2026-12-15T10:02:00.000Z',
      deleted: true,
    },
    {
      conversationId: 'c1',
      direction: 'inbound',
      remoteAt: '2026-12-15T10:03:00.000Z',
      moderationState: 'removed',
    },
    // c2: inbound, never answered.
    { conversationId: 'c2', direction: 'inbound', remoteAt: '2026-12-20T00:00:00.000Z' },
    // c3: inbound 09:00, reply at 11:00 (120 min).
    { conversationId: 'c3', direction: 'inbound', remoteAt: '2026-12-16T09:00:00.000Z' },
    { conversationId: 'c3', direction: 'outbound', remoteAt: '2026-12-16T11:00:00.000Z' },
  ]
  const audit = [
    { conversationId: 'c1', action: 'resolve', createdAt: '2026-12-15T12:00:00.000Z' },
    { conversationId: 'c3', action: 'resolve', createdAt: '2026-12-16T15:00:00.000Z' },
    { conversationId: 'c3', action: 'reopen', createdAt: '2026-12-17T09:00:00.000Z' },
  ]
  const care = computeCareMetrics({ conversations, items, audit, window: WINDOW, now: NOW })

  it('counts only eligible inbound items as volume', () => {
    expect(care.inboundVolume).toBe(3)
    expect(care.exclusions.deletedItems).toBe(1)
    expect(care.exclusions.removedItems).toBe(1)
    expect(care.exclusions.staffNotes).toBe(1)
  })

  it('reproduces first-response median/p90 with printed numerator and denominator', () => {
    const measure = care.measures.firstResponseMinutes
    expect(measure.status).toBe('reported')
    expect(measure.numerator).toBe(2)
    expect(measure.denominator).toBe(3)
    expect(measure.median).toBe(75) // (30 + 120) / 2
    expect(measure.p90).toBe(120)
  })

  it('reproduces resolution and reopen measures', () => {
    const resolution = care.measures.resolutionMinutes
    expect(resolution.numerator).toBe(2)
    expect(resolution.median).toBe(240) // c1: 120 min, c3: 360 min
    const reopen = care.measures.reopenRate
    expect(reopen.status).toBe('reported')
    expect(reopen.numerator).toBe(1)
    expect(reopen.denominator).toBe(2)
    expect(reopen.value).toBe(0.5)
  })

  it('reports response rate and backlog age from the same fixtures', () => {
    expect(care.measures.responseRate.value).toBeCloseTo(2 / 3)
    const backlog = care.measures.backlogAgeMinutes
    expect(backlog.sample).toBe(1) // only c2 is open
    expect(backlog.median).toBe(24 * 60)
  })

  it('marks SLA compliance unavailable without a policy instead of assuming it', () => {
    expect(care.measures.slaCompliance.status).toBe('unavailable')
    expect(care.measures.slaCompliance.value).toBeNull()
  })

  it('reads an empty cohort as insufficient, never as zeros', () => {
    const empty = computeCareMetrics({
      conversations: [],
      items: [],
      audit: [],
      window: WINDOW,
      now: NOW,
    })
    expect(empty.inboundVolume).toBe(0)
    expect(empty.measures.firstResponseMinutes.status).toBe('insufficient')
    expect(empty.measures.firstResponseMinutes.value).toBeNull()
    expect(empty.measures.reopenRate.status).toBe('insufficient')
    expect(empty.measures.responseRate.value).toBeNull()
  })
})

describe('SOI-09 — publish-time recommendations (A33)', () => {
  const post = (hour: number, engagement: number, denominator: number, day = 10) => ({
    externalPostId: `p-${hour}-${day}-${engagement}`,
    network: 'facebook',
    publishedAt: `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`,
    engagement,
    denominator,
    denominatorMetric: 'impressions',
  })

  it('withholds the pick when every bucket is under the sample threshold', () => {
    const result = buildPublishTimeRecommendations({
      posts: [post(9, 10, 100), post(9, 20, 100), post(14, 5, 100)],
      timeZone: 'UTC',
    })
    expect(result.status).toBe('insufficient')
    expect(result.best).toBeNull()
    expect(result.buckets.every((bucket) => bucket.insufficient)).toBe(true)
    expect(result.note).toContain('not causal lift')
  })

  it('shrinks small samples toward the mean and prints range + confidence', () => {
    const posts = [
      // Hour 9: three strong posts (rate 0.30 each).
      post(9, 30, 100, 10),
      post(9, 30, 100, 11),
      post(9, 30, 100, 12),
      // Hour 20: three weak posts (rate 0.05 each).
      post(20, 5, 100, 10),
      post(20, 5, 100, 11),
      post(20, 5, 100, 12),
    ]
    const result = buildPublishTimeRecommendations({ posts, timeZone: 'UTC' })
    expect(result.status).toBe('reported')
    expect(result.best?.hour).toBe(9)
    const nine = result.buckets.find((bucket) => bucket.hour === 9)!
    // Global mean 0.175; shrunk = (3*0.30 + 5*0.175) / 8 = 0.221875 — pulled toward the mean.
    expect(nine.meanRate).toBeCloseTo(0.3)
    expect(nine.shrunkRate).toBeCloseTo(0.221875)
    expect(nine.shrunkRate!).toBeLessThan(nine.meanRate!)
    expect(nine.minRate).toBeCloseTo(0.3)
    expect(nine.maxRate).toBeCloseTo(0.3)
    expect(nine.confidence).toBeCloseTo(3 / 8)
    expect(result.dateRange.start).toBe('2026-12-10T09:00:00.000Z')
  })
})

describe('SOI-09 — CSV export honesty (A30)', () => {
  it('exports unavailable as empty + reason, never 0, and labels reach as a per-post sum', () => {
    const report = {
      siteId: 'site-1',
      window: WINDOW,
      generatedAt: NOW.toISOString(),
      sources: 'labeled',
      platform: {
        status: 'reported',
        networks: [
          {
            network: 'threads',
            source: 'platform-reported',
            supportNote: 'views only',
            accounts: [],
            posts: [
              {
                externalPostId: 'post-1',
                remoteId: 't-1',
                publishedAt: '2026-12-15T10:00:00.000Z',
                metrics: {
                  views: { status: 'reported', value: 400, observedAt: '2026-12-16T00:00:00.000Z' },
                  impressions: {
                    status: 'unavailable',
                    reason: 'threads does not report impressions through its API.',
                  },
                },
              },
            ],
            totals: {
              reach: { status: 'reported', value: 250, observedAt: '2026-12-16T00:00:00.000Z' },
            },
            accountMetrics: {
              followersCount: { status: 'unavailable', reason: 'No profile observation.' },
              postsCount: { status: 'unavailable', reason: 'No profile observation.' },
            },
          },
        ],
      },
      care: {
        source: 'first-party-inbox',
        window: WINDOW,
        timeZone: 'UTC',
        exclusions: {
          deletedItems: 0,
          removedItems: 0,
          staffNotes: 0,
          duplicateItems: 0,
          note: 'n/a',
        },
        inboundVolume: 2,
        measures: {
          firstResponseMinutes: {
            status: 'insufficient',
            value: null,
            numerator: 0,
            denominator: 2,
            sample: 0,
            median: null,
            p90: null,
          },
        },
      },
      firstParty: { status: 'unavailable', reason: 'nothing consented yet' },
      benchmarks: { own: [], competitors: [], note: 'like-for-like only' },
      recommendations: {
        status: 'insufficient',
        goal: 'engagement',
        timeZone: 'UTC',
        shrinkageK: 5,
        minSamples: 3,
        eligiblePosts: 0,
        dateRange: { start: null, end: null },
        buckets: [],
        best: null,
        note: 'correlation only',
      },
      settings: { weeklySummaryEnabled: true, xReadCapUsd: null },
    } as unknown as AnalyticsReport
    const csv = analyticsReportToCsv(report)
    expect(csv).toContain(
      'threads/t-1,impressions,,unavailable: threads does not report impressions',
    )
    expect(csv).not.toContain('impressions,0')
    expect(csv).toContain('sum of per-post reach in this network — not unique people')
    expect(csv).toContain('first-party,site,attribution,,unavailable: nothing consented yet')
  })
})
