/**
 * ACQ-01F — acquisition intelligence and honest attribution (charter
 * §9), pure-module proof.
 *
 * Deterministic journeys only: first-touch and last-non-direct must
 * credit different campaigns on a multi-campaign journey; a touch
 * outside the owner-ruled 30-day lookback must never credit; an
 * untrusted or unreconciled signup claim must classify to nothing;
 * immature cohorts must be excluded from rates rather than counted
 * as failures; models are never summed.
 */
import { describe, expect, it } from 'vitest'

import {
  acquisitionCsv,
  classifyOutcome,
  summarizeAcquisitionAttribution,
  type VerifiedConversion,
} from '../../src/modules/analytics/acquisition-attribution'
import { campaignParameters } from '../../src/modules/analytics/operator-report'
import { ACQUISITION_GOAL_EVENT_TYPES } from '../../src/modules/social/acquisition'

type Row = Record<string, unknown>

const WINDOW = { start: '2026-11-01T00:00:00.000Z', end: '2026-12-11T00:00:00.000Z' }
const NOW = new Date(WINDOW.end)

const touch = (subject: string, at: string, utm: Record<string, string> = {}): Row => ({
  eventType: 'page_view',
  occurredAt: at,
  anonymousHash: subject,
  trusted: false,
  context: { siteId: 'site-1', utm, path: '/landing' },
  properties: { source: 'browser' },
})

const conversion = (
  goal: VerifiedConversion['goal'],
  subject: string | null,
  at: string,
  source: string,
): VerifiedConversion => ({ eventId: `ev-${source}-${at}`, goal, occurredAt: at, subject, source })

const CAMPAIGNS: Row[] = [
  {
    id: 'camp-a',
    title: 'Launch A',
    goalKind: 'member-signup',
    acquisitionKey: 'acq_aaaaaaaaaaaaaaaaaaaa',
  },
  {
    id: 'camp-b',
    title: 'Launch B',
    goalKind: 'member-signup',
    acquisitionKey: 'acq_bbbbbbbbbbbbbbbbbbbb',
  },
  {
    id: 'camp-c',
    title: 'Quiet C',
    goalKind: 'newsletter-confirmation',
    acquisitionKey: 'acq_cccccccccccccccccccc',
  },
]
const KEY_A = 'acq_aaaaaaaaaaaaaaaaaaaa'
const KEY_B = 'acq_bbbbbbbbbbbbbbbbbbbb'

const summarize = (
  overrides: Partial<Parameters<typeof summarizeAcquisitionAttribution>[0]> = {},
) =>
  summarizeAcquisitionAttribution({
    events: [],
    conversions: [],
    campaigns: CAMPAIGNS,
    deliveries: [],
    queue: [],
    variants: [],
    inviteJoins: [],
    window: WINDOW,
    now: NOW,
    ...overrides,
  })

describe('ACQ-01F — classifyOutcome', () => {
  const outcomeRow = (overrides: Row = {}): Row => ({
    eventType: 'signup',
    occurredAt: '2026-11-10T00:00:00.000Z',
    anonymousHash: 'subject-1',
    trusted: true,
    context: { siteId: 'site-1', sourceEventId: 'members:member-1' },
    properties: { source: 'members', canonicalOutcomeId: 'member-1' },
    ...overrides,
  })

  it('classifies a trusted member signup by its canonical source', () => {
    expect(classifyOutcome(outcomeRow())?.goal).toBe('member-signup')
    expect(
      classifyOutcome(
        outcomeRow({
          context: { siteId: 'site-1', sourceEventId: 'subscribers:sub-1' },
          properties: { source: 'subscribers', canonicalOutcomeId: 'sub-1' },
        }),
      )?.goal,
    ).toBe('newsletter-confirmation')
  })

  it('rejects untrusted claims, forged sources and mismatched canonical ids', () => {
    expect(classifyOutcome(outcomeRow({ trusted: false }))).toBeNull()
    expect(
      classifyOutcome(
        outcomeRow({
          context: { siteId: 'site-1', sourceEventId: 'members:member-2' },
        }),
      ),
    ).toBeNull()
    expect(
      classifyOutcome(
        outcomeRow({
          properties: { source: 'orders', canonicalOutcomeId: 'member-1' },
        }),
      ),
    ).toBeNull()
    expect(classifyOutcome(outcomeRow({ eventType: 'page_view' }))).toBeNull()
  })

  it('keeps the ACQ contract honest: both signup goals measured, participation unmeasured', () => {
    expect(ACQUISITION_GOAL_EVENT_TYPES['member-signup']).toBe('signup')
    expect(ACQUISITION_GOAL_EVENT_TYPES['newsletter-confirmation']).toBe('signup')
    expect(ACQUISITION_GOAL_EVENT_TYPES['qualified-participation']).toBeNull()
  })
})

describe('ACQ-01F — attribution models and the 30-day lookback', () => {
  it('credits first-touch and last-non-direct to different campaigns on one journey', () => {
    const summary = summarize({
      events: [
        touch('s1', '2026-11-02T00:00:00.000Z', {
          utm_campaign: KEY_A,
          utm_source: 'mastodon',
          utm_content: 'link-1',
        }),
        touch('s1', '2026-11-07T00:00:00.000Z', { utm_campaign: KEY_B, utm_source: 'bluesky' }),
        touch('s2', '2026-11-03T00:00:00.000Z', { utm_campaign: KEY_A }),
      ],
      conversions: [
        conversion('member-signup', 's1', '2026-11-08T00:00:00.000Z', 'members:m1'),
        conversion('member-signup', 's2', '2026-11-04T00:00:00.000Z', 'members:m2'),
      ],
    })
    const a = summary.campaigns.find((row) => row.campaign === KEY_A)!
    const b = summary.campaigns.find((row) => row.campaign === KEY_B)!
    // s1: first A, last B. s2: A under both models.
    expect(a.attributedJoins).toEqual({ firstTouch: 2, lastNonDirect: 1 })
    expect(b.attributedJoins).toEqual({ firstTouch: 0, lastNonDirect: 1 })
    // Models are separate views: each model credits each conversion once.
    expect(a.attributedJoins.firstTouch + b.attributedJoins.firstTouch).toBe(2)
    expect(a.attributedJoins.lastNonDirect + b.attributedJoins.lastNonDirect).toBe(2)
    // Matched-cohort rates: A has subjects {s1, s2} and 1 last-non-direct join; B has {s1} and 1.
    expect(a.joinConversionRate).toBe('50.0')
    expect(b.joinConversionRate).toBe('100.0')
    expect(a.arrivals.bySource).toEqual({ mastodon: 1, unknown: 1 })
    expect(a.arrivals.byContent).toEqual({ 'link-1': 1, unknown: 1 })
  })

  it('never credits a touch older than 30 days, and credits one at 29 days', () => {
    const summary = summarize({
      events: [
        touch('old', '2026-10-05T00:00:00.000Z', { utm_campaign: KEY_A }),
        touch('fresh', '2026-10-13T00:00:00.000Z', { utm_campaign: KEY_A }),
      ],
      conversions: [
        conversion('member-signup', 'old', '2026-11-10T00:00:00.000Z', 'members:m-old'),
        conversion('member-signup', 'fresh', '2026-11-10T00:00:00.000Z', 'members:m-fresh'),
      ],
    })
    const a = summary.campaigns.find((row) => row.campaign === KEY_A)!
    expect(a.attributedJoins.lastNonDirect).toBe(1)
    expect(summary.totals.unattributedConversions).toBe(1)
  })

  it('separates direct arrivals, unknown conversions and zero-denominator campaigns', () => {
    const summary = summarize({
      events: [touch('walk-in', '2026-11-05T00:00:00.000Z')],
      conversions: [
        conversion('member-signup', 'walk-in', '2026-11-06T00:00:00.000Z', 'members:m3'),
        conversion('member-signup', null, '2026-11-06T00:00:00.000Z', 'members:m4'),
      ],
    })
    expect(summary.totals.directArrivals).toBe(1)
    expect(summary.totals.measuredArrivals).toBe(0)
    expect(summary.totals.unattributedConversions).toBe(1)
    expect(summary.totals.unknownConversions).toBe(1)
    const c = summary.campaigns.find((row) => row.campaign === 'acq_cccccccccccccccccccc')!
    expect(c.joinConversionRate).toBeNull()
  })
})

describe('ACQ-01F — delivery stages, cohorts, referrals, timing', () => {
  it('counts delivery stages from operational records and flags unlinked rows', () => {
    const summary = summarize({
      variants: [
        { campaignKey: KEY_A, approved: true },
        { campaignKey: KEY_A, approved: false },
        { campaignKey: null, approved: true },
      ],
      queue: [
        {
          campaignKey: KEY_A,
          network: 'mastodon',
          scheduledFor: '2026-11-02T15:00:00.000Z',
          timeZone: 'UTC',
          delivered: true,
        },
      ],
      deliveries: [
        { campaignKey: KEY_A, network: 'mastodon', deliveredApi: true, assisted: false },
        { campaignKey: KEY_A, network: 'instagram', deliveredApi: false, assisted: true },
      ],
    })
    const a = summary.campaigns.find((row) => row.campaign === KEY_A)!
    expect(a.deliveries.approved).toBe(1)
    expect(a.deliveries.enqueued).toBe(1)
    expect(a.deliveries.deliveredApi).toBe(1)
    expect(a.deliveries.assisted).toBe(1)
    expect(a.deliveries.byNetwork.mastodon).toEqual({ deliveredApi: 1, assisted: 0 })
    expect(summary.totals.unlinkedDeliveries).toBe(1)
    expect(summary.timing.sampleSize).toBe(1)
    expect(summary.timing.sufficient).toBe(false)
    expect(summary.totals.costPerAcquiredMember).toBeNull()
  })

  it('activates matured joins only, and windows retention honestly', () => {
    const summary = summarize({
      events: [
        // m1 joins Nov 2, submits a form Nov 5 (activation), returns Nov 9 (D7) and Dec 2 (D30).
        {
          eventType: 'form_submit',
          occurredAt: '2026-11-05T00:00:00.000Z',
          anonymousHash: 'm1',
          trusted: true,
          context: { siteId: 'site-1' },
          properties: {},
        },
        touch('m1', '2026-11-09T00:00:00.000Z'),
        touch('m1', '2026-12-02T00:00:00.000Z'),
        // m2 joins Dec 9: immature for every cohort at the Dec 11 horizon.
        touch('m2', '2026-12-09T00:00:00.000Z'),
      ],
      conversions: [
        conversion('member-signup', 'm1', '2026-11-02T00:00:00.000Z', 'members:m1'),
        conversion('member-signup', 'm2', '2026-12-09T00:00:00.000Z', 'members:m2'),
      ],
    })
    expect(summary.cohorts.activation.joins).toBe(2)
    expect(summary.cohorts.activation.maturedJoins).toBe(1)
    expect(summary.cohorts.activation.immatureJoins).toBe(1)
    expect(summary.cohorts.activation.activatedJoins).toBe(1)
    expect(summary.cohorts.activation.rate).toBe('100.0')
    const d7 = summary.cohorts.retention.find((row) => row.key === 'd7')!
    const d30 = summary.cohorts.retention.find((row) => row.key === 'd30')!
    expect(d7).toMatchObject({ maturedCohort: 1, retained: 1, rate: '100.0' })
    expect(d30).toMatchObject({ maturedCohort: 1, retained: 1, rate: '100.0' })
  })

  it('counts referral joins from the ledger at site level only', () => {
    const summary = summarize({
      inviteJoins: [
        { invite: 'inv-1', member: 'm9', joinedAt: '2026-11-03T00:00:00.000Z' },
        { invite: 'inv-1', member: 'm10', joinedAt: '2026-11-04T00:00:00.000Z' },
        { invite: 'inv-2', member: 'm11', joinedAt: '2026-11-05T00:00:00.000Z' },
      ],
    })
    expect(summary.referralJoins.joins).toBe(3)
    expect(summary.referralJoins.distinctInvites).toBe(2)
    for (const row of summary.campaigns) expect(JSON.stringify(row)).not.toContain('inv-1')
  })
})

describe('ACQ-01F — collect capture and CSV hardening', () => {
  it('captures utm_content and utm_term under the same label discipline', () => {
    expect(
      campaignParameters(
        '/landing?utm_campaign=acq_x&utm_source=mastodon&utm_medium=social&utm_content=link-9&utm_term=launch',
      ),
    ).toEqual({
      utm_campaign: 'acq_x',
      utm_source: 'mastodon',
      utm_medium: 'social',
      utm_content: 'link-9',
      utm_term: 'launch',
    })
    // Labels only: an email-shaped value is refused, never retained.
    expect(campaignParameters('/landing?utm_content=person@example.com')).toEqual({})
  })

  it('hardens formula-leading cells in the CSV export', () => {
    const summary = summarize({
      campaigns: [
        {
          id: 'camp-x',
          title: 'X',
          goalKind: '=HYPERLINK("https://evil.example")',
          acquisitionKey: 'acq_xxxxxxxxxxxxxxxxxxxx',
        },
      ],
    })
    const csv = acquisitionCsv(summary)
    expect(csv).toContain("'=HYPERLINK")
    expect(csv.split('\n')[0]).toContain('join_conversion_rate_pct')
  })
})
