/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-09 — analytics, benchmarking and decision support:
 * real-Payload acceptance on a migrations-built PostgreSQL
 * database (charter §7 SOI-09; gates A30–A33).
 *
 * Proves, entirely in harness (the provider is a fake adapter
 * injected through the ingest seam):
 *   - ingestion snapshots ONLY the metrics the network's support
 *     matrix allows (the fake returns views/saves/comments the
 *     Facebook adapter never requests — none are written), so a
 *     metric with no row is unavailable in the report, never 0;
 *   - re-running the same poll converges on the dedupeKey, and a
 *     later restated value wins in the report — no double count;
 *   - X and TikTok are never planned and ingest as unavailable
 *     (X additionally names the owner-cap rule);
 *   - care measures compute from directions/timestamps/audit
 *     only, and a DM body planted in an interaction item appears
 *     NOWHERE in the report JSON or the CSV export;
 *   - A32: a tagged, consented landing → member signup appears
 *     exactly once in the labeled first-party section through
 *     the ACQ-01F loader, and stays once on a second read;
 *   - the weekly summary is on by default, converges per site +
 *     week, and stops when the owner turns it off; settings
 *     round-trip the X cap;
 *   - benchmarks read the SOI-07 competitor observation
 *     like-for-like, and an unobserved own profile stays null.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { POST as handleCollect } from '../../src/app/(frontend)/api/analytics/collect/route'
import { POST as handleConsent } from '../../src/app/(frontend)/api/analytics/consent/route'
import { recordBrowserOutcome } from '../../src/modules/analytics/browser-events'
import type { NormalizedAnalytics, SocialProviderAdapter } from '../../src/modules/social/contracts'
import {
  ingestAccountAnalytics,
  planAnalyticsPolls,
  sweepDueAnalyticsPolls,
} from '../../src/modules/social/analytics-ingest'
import {
  analyticsReportToCsv,
  getAnalyticsSettings,
  loadAnalyticsReport,
  runAnalyticsWeeklySummary,
  saveAnalyticsReport,
  updateAnalyticsSettings,
  type AnalyticsScope,
} from '../../src/modules/social/analytics-report'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
const HOST = `soi09-${nonce}.test`
const ORIGIN = `http://${HOST}`
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const KEY = 'acq_abcdefghjkmnpqrstuvw'
const PRIVATE_BODY = ['DM', 'BODY', 'MUST', 'NOT', 'LEAK', nonce].join('-')

let payload: Payload
let siteId = ''
let actorId = ''
let fbAccount: any
let xAccount: any
let likesNow = 120

const scope = (): AnalyticsScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})

const window = () => ({
  start: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  end: new Date(Date.now() + 86_400_000).toISOString(),
})

const fakeFacebookAdapter: SocialProviderAdapter = {
  network: 'facebook',
  mode: 'fixture',
  capabilities: {
    postTypes: ['text'],
    textLimit: null,
    media: { images: false, video: false, audio: false },
    threads: false,
    linkCards: 'none',
    edit: false,
    delete: false,
    nativeScheduling: false,
  } as never,
  fetchAnalytics: async (remotePostId: string): Promise<NormalizedAnalytics> => ({
    deliveryId: `del-${remotePostId}`,
    remotePostId,
    retrievedAt: new Date(),
    metrics: {
      impressions: 1000,
      reach: 800,
      // The real Facebook adapter never requests these; the fake
      // returns them anyway to prove the matrix filters them out.
      views: 9999,
      clicks: 50,
      likes: likesNow,
      comments: 30,
      shares: 10,
      saves: 777,
      engagementRate: 0,
    },
    rawPlatformMetrics: { post_impressions: 1000 },
  }),
}

const resolveFake = () => fakeFacebookAdapter

const snapshotRows = async (accountId: string) =>
  (
    await payload.find({
      collection: 'social-metric-snapshots' as never,
      where: { account: { equals: accountId } } as never,
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
  ).docs as any[]

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-09 ${nonce}`,
      slug: `soi09-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)

  const user: any = await payload.create({
    collection: 'users',
    data: {
      email: `soi09-operator-${nonce}@example.test`,
      password: ['soi09', 'pass', nonce].join('-'),
      name: 'SOI-09 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(user.id)

  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  })) as any
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: {
        ...((settings.canonicalOriginsBySite as Record<string, string>) ?? {}),
        [siteId]: ORIGIN,
      },
      privacy: { ...((settings.privacy as Record<string, unknown>) ?? {}), analyticsEnabled: true },
    },
    overrideAccess: true,
  } as never)

  const createAccount = async (network: string, label: string) =>
    payload.create({
      collection: 'social-accounts',
      data: {
        site: siteId,
        displayName: `SOI-09 ${label} ${nonce}`,
        network,
        actorType: 'site',
        externalAccountId: `soi09-${network}-${nonce}`,
        capabilityState: 'available',
        capabilities: {},
        credentialHealth: 'healthy',
      } as never,
      overrideAccess: true,
    }) as Promise<any>
  fbAccount = await createAccount('facebook', 'Facebook')
  xAccount = await createAccount('x', 'X')
  await createAccount('tiktok', 'TikTok')

  const campaign: any = await payload.create({
    collection: 'campaigns',
    data: {
      site: siteId,
      title: `SOI-09 launch ${nonce}`,
      goalKind: 'member-signup',
      acquisitionKey: KEY,
      status: 'published',
    } as never,
    overrideAccess: true,
  })

  const draft: any = await payload.create({
    collection: 'social-drafts',
    data: {
      site: siteId,
      title: `SOI-09 draft ${nonce}`,
      campaign: String(campaign.id),
      status: 'approved',
    } as never,
    overrideAccess: true,
  })
  const variant: any = await payload.create({
    collection: 'social-network-variants',
    data: {
      draft: String(draft.id),
      account: String(fbAccount.id),
      label: 'Facebook launch',
      network: 'facebook',
      text: 'Launch post',
      status: 'published',
      idempotencyKey: `soi09-variant-${nonce}`,
    } as never,
    overrideAccess: true,
  })
  const publishedAt = new Date(Date.now() - 3_600_000).toISOString()
  await payload.create({
    collection: 'external-posts',
    data: {
      variant: String(variant.id),
      account: String(fbAccount.id),
      remoteId: `soi09-fb-post-${nonce}`,
      deliveryMethod: 'provider-api',
      remoteState: 'published',
      publishedAt,
    } as never,
    overrideAccess: true,
  })

  // Inbox fixtures: one conversation, an inbound DM carrying a
  // secret body, an outbound reply 45 minutes later, a resolve.
  const conversation: any = await payload.create({
    collection: 'social-conversations',
    data: {
      site: siteId,
      account: String(fbAccount.id),
      canonicalKey: `soi09-conv-${nonce}`,
      channelType: 'direct',
      threadRemoteId: `soi09-thread-${nonce}`,
      status: 'resolved',
      priority: 'normal',
      lastInboundAt: publishedAt,
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
  const itemBase = {
    site: siteId,
    account: String(fbAccount.id),
    conversation: String(conversation.id),
    retentionCategory: 'interaction',
  }
  await payload.create({
    collection: 'social-interaction-items',
    data: {
      ...itemBase,
      canonicalKey: `soi09-item-in-${nonce}`,
      direction: 'inbound',
      remoteId: `soi09-in-${nonce}`,
      body: PRIVATE_BODY,
      remoteAt: publishedAt,
    } as never,
    overrideAccess: true,
  })
  await payload.create({
    collection: 'social-interaction-items',
    data: {
      ...itemBase,
      canonicalKey: `soi09-item-out-${nonce}`,
      direction: 'outbound',
      remoteId: `soi09-out-${nonce}`,
      body: 'Thanks — sorted.',
      remoteAt: new Date(Date.parse(publishedAt) + 45 * 60_000).toISOString(),
    } as never,
    overrideAccess: true,
  })
  await payload.create({
    collection: 'social-inbox-audit',
    data: {
      site: siteId,
      conversation: String(conversation.id),
      actor: actorId,
      action: 'resolve',
      detail: {},
    } as never,
    overrideAccess: true,
  })

  // A32 journey: consent → tagged landing → member signup.
  const consentRes = await handleConsent(
    new Request(`http://${HOST}/api/analytics/consent`, {
      method: 'POST',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json', 'user-agent': UA },
      body: JSON.stringify({
        siteId,
        choices: { necessary: true, analytics: true, personalization: false, marketing: false },
      }),
    }),
  )
  expect(consentRes.status).toBe(200)
  const cookie = (consentRes.headers.get('set-cookie') ?? '').split(';')[0]
  const landing = await handleCollect(
    new Request(`http://${HOST}/api/analytics/collect`, {
      method: 'POST',
      headers: {
        host: HOST,
        origin: ORIGIN,
        cookie,
        'content-type': 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify({
        id: `soi09-view-${nonce}`,
        siteId,
        eventType: 'page_view',
        path: `/articles/launch?utm_campaign=${KEY}&utm_source=facebook&utm_medium=social`,
      }),
    }),
  )
  expect(landing.status).toBe(201)
  const member: any = await payload.create({
    collection: 'members',
    data: {
      displayName: `SOI-09 Member ${nonce}`,
      status: 'active',
      verifiedEmailAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })
  await recordBrowserOutcome(
    payload,
    new Request(`http://${HOST}/api/member-auth/magic-link/complete`, {
      method: 'POST',
      headers: { host: HOST, cookie, 'user-agent': UA },
    }),
    siteId,
    { id: String(member.id), eventType: 'signup', collection: 'members' },
  )
}, 180_000)

describe('SOI-09 — ingestion honesty (A30)', () => {
  it('snapshots only support-matrix metrics; the same poll converges; a restatement wins latest', async () => {
    const now1 = new Date()
    const first = await ingestAccountAnalytics(payload, fbAccount, {
      now: now1,
      resolveAdapter: resolveFake,
    })
    expect(first.status).toBe('ok')
    expect(first.snapshotsWritten).toBe(4) // impressions, reach, clicks, likes — nothing else
    let rows = await snapshotRows(String(fbAccount.id))
    expect(rows.map((row) => row.metric).sort()).toEqual([
      'clicks',
      'impressions',
      'likes',
      'reach',
    ])
    expect(rows.find((row) => row.metric === 'likes')?.value).toBe(120)

    const again = await ingestAccountAnalytics(payload, fbAccount, {
      now: now1,
      resolveAdapter: resolveFake,
    })
    expect(again.snapshotsWritten).toBe(4)
    rows = await snapshotRows(String(fbAccount.id))
    expect(rows).toHaveLength(4) // converged on dedupeKey, not duplicated

    likesNow = 150
    const later = new Date(now1.getTime() + 3_600_000)
    await ingestAccountAnalytics(payload, fbAccount, { now: later, resolveAdapter: resolveFake })
    rows = await snapshotRows(String(fbAccount.id))
    expect(rows).toHaveLength(8) // restatement adds rows; history is not rewritten

    const report = await loadAnalyticsReport(payload, scope(), { siteId, window: window() })
    const facebook = report.platform.networks.find((section) => section.network === 'facebook')!
    expect(facebook.totals.likes).toMatchObject({ status: 'reported', value: 150 })
    expect(facebook.totals.impressions).toMatchObject({ status: 'reported', value: 1000 })
    const post = facebook.posts[0]!
    // Views/saves/comments/shares were returned by the fake but are
    // not Facebook-matrix metrics: unavailable, never the fake's numbers.
    expect(post.metrics.views?.status).toBe('unavailable')
    expect(post.metrics.saves?.status).toBe('unavailable')
    // The fake's marker metrics (views: 9999, saves: 777) must never
    // appear AS metric values anywhere in the platform report.
    // Assert on the metric values themselves, not on substrings of
    // the serialized report: the report also carries random account
    // UUIDs, and a UUID can contain '777' by chance — that flaked
    // CI on PR #388 (UUID …9a60-77730547f16e) while every metric
    // behaved correctly.
    const metricValues: number[] = []
    for (const network of report.platform.networks) {
      const cells = [
        ...Object.values(network.totals),
        ...Object.values(network.accountMetrics),
        ...network.posts.flatMap((networkPost) => Object.values(networkPost.metrics)),
      ]
      for (const cell of cells) {
        if (cell.status === 'reported') metricValues.push(cell.value)
      }
    }
    expect(metricValues).not.toContain(9999)
    expect(metricValues).not.toContain(777)
  })

  it('never plans X or TikTok, and X ingest names the cap rule', async () => {
    const plans = planAnalyticsPolls({
      accounts: [
        { id: String(fbAccount.id), network: 'facebook', siteId },
        { id: String(xAccount.id), network: 'x', siteId },
      ],
    })
    expect(plans.find((plan) => plan.network === 'x')?.action).toBe('skip')
    expect(plans.find((plan) => plan.network === 'x')?.reason).toContain('owner-cap-required')
    const xResult = await ingestAccountAnalytics(payload, xAccount, { resolveAdapter: resolveFake })
    expect(xResult.status).toBe('unavailable')
    expect(xResult.reason).toContain('hard cap')
    const sweep = await sweepDueAnalyticsPolls(payload, { resolveAdapter: resolveFake })
    const myPlans = sweep.plans.filter((plan) =>
      [String(fbAccount.id), String(xAccount.id)].includes(plan.accountId),
    )
    expect(myPlans.find((plan) => plan.network === 'facebook')?.action).toBe('poll')
    expect(myPlans.find((plan) => plan.network === 'x')?.action).toBe('skip')
  })
})

describe('SOI-09 — report, care and privacy (A31, A32)', () => {
  it('computes care from timestamps only and never leaks the DM body', async () => {
    const report = await loadAnalyticsReport(payload, scope(), { siteId, window: window() })
    expect(report.care.inboundVolume).toBe(1)
    expect(report.care.measures.firstResponseMinutes).toMatchObject({
      status: 'reported',
      numerator: 1,
      denominator: 1,
      median: 45,
    })
    expect(report.care.measures.resolutionMinutes.status).toBe('reported')
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain(PRIVATE_BODY)
    const csv = analyticsReportToCsv(report)
    expect(csv).not.toContain(PRIVATE_BODY)
    expect(csv).toContain('inbox-care')
  })

  it('shows the consented tagged signup exactly once in the first-party section (A32)', async () => {
    const report = await loadAnalyticsReport(payload, scope(), { siteId, window: window() })
    expect(report.firstParty.status).toBe('reported')
    if (report.firstParty.status !== 'reported') throw new Error('first-party unavailable')
    const campaign = report.firstParty.summary.campaigns.find((row) => row.campaign === KEY)
    expect(campaign).toBeTruthy()
    expect(campaign!.attributedJoins.firstTouch).toBe(1)
    expect(campaign!.attributedJoins.lastNonDirect).toBe(1)
    const second = await loadAnalyticsReport(payload, scope(), { siteId, window: window() })
    if (second.firstParty.status !== 'reported') throw new Error('first-party unavailable')
    expect(
      second.firstParty.summary.campaigns.find((row) => row.campaign === KEY)!.attributedJoins
        .firstTouch,
    ).toBe(1)
  })

  it('keeps benchmarks like-for-like and unobserved profiles null, not zero', async () => {
    const stream: any = await payload.create({
      collection: 'social-listening-streams',
      data: {
        site: siteId,
        label: `SOI-09 rival ${nonce}`,
        account: String(fbAccount.id),
        network: 'facebook',
        kind: 'competitor-metrics',
        sourceConfig: { competitorHandle: 'rival-page' },
        status: 'active',
        retentionCategory: 'operational',
      } as never,
      overrideAccess: true,
    })
    await payload.create({
      collection: 'social-listening-observations',
      data: {
        site: siteId,
        stream: String(stream.id),
        account: String(fbAccount.id),
        dedupeKey: `soi09-rival-${nonce}`,
        network: 'facebook',
        sourceKind: 'competitor-metrics',
        authorHandle: '@rival-page',
        remoteAt: new Date().toISOString(),
        metrics: { followersCount: 5000, followsCount: 12, postsCount: 42, handle: 'rival-page' },
        evidenceLevel: 'provider-verified',
        retentionCategory: 'operational',
      } as never,
      overrideAccess: true,
    })
    const report = await loadAnalyticsReport(payload, scope(), { siteId, window: window() })
    const rival = report.benchmarks.competitors.find((row) => row.label === '@rival-page')
    expect(rival).toMatchObject({ followersCount: 5000, postsCount: 42 })
    const own = report.benchmarks.own.find((row) => row.network === 'facebook')
    expect(own?.followersCount).toBeNull() // no profile observation recorded — unavailable, not 0
  })
})

describe('SOI-09 — saved reports, settings and the weekly summary', () => {
  it('saves a report with its aggregate payload', async () => {
    const saved = await saveAnalyticsReport(payload, scope(), {
      siteId,
      label: `SOI-09 saved ${nonce}`,
      window: window(),
    })
    expect(saved.id).toBeTruthy()
    const row: any = await payload.findByID({
      collection: 'social-analytics-reports' as never,
      id: saved.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(row.lastReport.platform.status).toBe('reported')
  })

  it('runs the weekly summary by default, converges per week, and honors the off switch', async () => {
    const first = await runAnalyticsWeeklySummary(payload, { siteId })
    expect(first).toHaveLength(1)
    expect(first[0]!.created).toBe(true)
    const second = await runAnalyticsWeeklySummary(payload, { siteId })
    expect(second[0]!.created).toBe(false)
    expect(second[0]!.reportId).toBe(first[0]!.reportId)

    const updated = await updateAnalyticsSettings(payload, scope(), {
      siteId,
      weeklySummaryEnabled: false,
      xReadCapUsd: 25,
    })
    expect(updated).toEqual({ weeklySummaryEnabled: false, xReadCapUsd: 25 })
    expect(await getAnalyticsSettings(payload, siteId)).toEqual({
      weeklySummaryEnabled: false,
      xReadCapUsd: 25,
    })
    const third = await runAnalyticsWeeklySummary(payload, { siteId })
    expect(third[0]!.skipped).toBe('weekly-summary-off')
  })

  it('refuses a site outside the operator scope', async () => {
    await expect(
      loadAnalyticsReport(
        payload,
        { actorId, isGlobalOwner: false, authorizedSiteIds: [] },
        {
          siteId,
          window: window(),
        },
      ),
    ).rejects.toThrow(/Forbidden/)
  })
})
