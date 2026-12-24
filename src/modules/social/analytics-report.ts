/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'

import {
  loadAcquisitionReport,
  type AcquisitionSummary,
} from '../analytics/acquisition-attribution'
import { businessMinutesBetween, isUsableSchedule, type BusinessSchedule } from './inbox-sla'
import { analyticsSupportFor, type AnalyticsMetricKey } from './analytics-ingest'

/**
 * SOI-09 — the analytics report (charter §7 SOI-09; gates
 * A30–A33; pre-clear adopted 2026-12-23).
 *
 * Two kinds of numbers live in this report, always labeled,
 * never blended:
 * - platform-reported: what each network's official API said
 *   about the owner's own posts, snapshotted by
 *   analytics-ingest.ts through the support matrix;
 * - first-party: what the owner's own site recorded through the
 *   consent + attribution machinery (ACQ-01F's
 *   loadAcquisitionReport, surfaced as-is).
 *
 * Honesty rules enforced by construction:
 * - a metric with no snapshot row is `unavailable`, never 0
 *   (A30) — the legacy aggregateAnalytics in analytics.ts sums
 *   reach across networks and is never called here;
 * - reach is totaled only within one network and labeled as a
 *   sum of per-post reach, never as unique people;
 * - paid stays separate from organic: snapshots carry a
 *   dimension, every row is `unknown` until SOI-11, and totals
 *   print the dimension they sum;
 * - care measures print numerator, denominator, exclusions and
 *   sample next to every number (A31);
 * - recommendations come only from the account's own eligible
 *   history, shrink small samples, and withhold the pick when
 *   the data is sparse (A33); correlation is labeled, never
 *   dressed as causal lift;
 * - benchmarks are like-for-like public metrics only (own
 *   profile vs SOI-07 competitor observations, same metric
 *   names); a missing denominator stays unavailable and no
 *   industry average is ever invented;
 * - nothing in this module reads a message body. Care metrics
 *   are computed from directions, timestamps and audit actions
 *   only, so DM content cannot enter a chart, a report or an
 *   export (fail-closed, charter §11).
 */

export interface AnalyticsScope {
  actorId: string
  isGlobalOwner: boolean
  authorizedSiteIds: string[]
}

export interface AnalyticsWindow {
  start: string
  end: string
}

export type MetricCell =
  | { status: 'reported'; value: number; observedAt: string }
  | { status: 'unavailable'; reason: string }

const unavailable = (reason: string): MetricCell => ({ status: 'unavailable', reason })

const relationId = (value: any): string => String(value?.id ?? value ?? '')

export const CANONICAL_METRICS: readonly AnalyticsMetricKey[] = [
  'impressions',
  'reach',
  'views',
  'clicks',
  'likes',
  'comments',
  'shares',
  'saves',
]

/* ------------------------- percentiles ------------------------- */

export function percentile(sortedAsc: number[], p: number): number | null {
  if (!sortedAsc.length) return null
  const rank = Math.ceil((p / 100) * sortedAsc.length)
  return sortedAsc[Math.min(sortedAsc.length, Math.max(1, rank)) - 1]!
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/* --------------------------- care (A31) ------------------------ */

export interface CareExclusions {
  deletedItems: number
  removedItems: number
  staffNotes: number
  /** The projection dedupes by canonical key before storage, so duplicates never become rows. */
  duplicateItems: 0
  note: string
}

export interface CareMeasure {
  status: 'reported' | 'insufficient' | 'unavailable'
  /** Median minutes for duration measures; a 0..1 ratio for rates. Null unless reported. */
  value: number | null
  numerator: number
  denominator: number
  sample: number
  median: number | null
  p90: number | null
  note?: string
}

export interface CareSection {
  source: 'first-party-inbox'
  window: AnalyticsWindow
  timeZone: string
  exclusions: CareExclusions
  inboundVolume: number
  measures: {
    firstResponseMinutes: CareMeasure
    resolutionMinutes: CareMeasure
    reopenRate: CareMeasure
    backlogAgeMinutes: CareMeasure
    responseRate: CareMeasure
    slaCompliance: CareMeasure
  }
}

interface CareConversationRow {
  id: string
  status: string
  priority: string
  lastInboundAt?: string | null
}
interface CareItemRow {
  conversationId: string
  direction: string
  remoteAt: string
  deleted?: boolean | null
  moderationState?: string | null
}
interface CareAuditRow {
  conversationId: string
  action: string
  createdAt: string
}

const OPEN_STATUSES = ['new', 'assigned', 'open', 'pending', 'snoozed']
const minutes = (fromIso: string, toIso: string): number =>
  (Date.parse(toIso) - Date.parse(fromIso)) / 60_000

/**
 * Pure care-metric computation (A31): the same fixture rows
 * always reproduce the same measures, and every measure carries
 * its numerator, denominator, exclusions and sample. Items are
 * directions + timestamps only — bodies are never read here.
 */
export function computeCareMetrics(input: {
  conversations: CareConversationRow[]
  items: CareItemRow[]
  audit: CareAuditRow[]
  window: AnalyticsWindow
  now: Date
  slaPolicy?: Record<string, any> | null
  businessHours?: BusinessSchedule | null
  timeZone?: string
}): CareSection {
  const { window } = input
  const inWindow = (iso: string) => iso >= window.start && iso < window.end
  const exclusions: CareExclusions = {
    deletedItems: 0,
    removedItems: 0,
    staffNotes: 0,
    duplicateItems: 0,
    note: 'Excluded from every measure: deleted items, removed (moderated) items and staff notes. Spam and bot acknowledgments carry no separate flag in the source data, so none are excluded under those labels; duplicates never become rows because the inbound projection dedupes by canonical key before storage.',
  }
  const eligible = (item: CareItemRow): boolean => {
    if (item.deleted) {
      exclusions.deletedItems += 1
      return false
    }
    if (item.moderationState === 'removed') {
      exclusions.removedItems += 1
      return false
    }
    if (item.direction === 'note') {
      exclusions.staffNotes += 1
      return false
    }
    return item.direction === 'inbound' || item.direction === 'outbound'
  }
  const itemsByConversation = new Map<string, CareItemRow[]>()
  for (const item of input.items) {
    if (!eligible(item)) continue
    const list = itemsByConversation.get(item.conversationId) ?? []
    list.push(item)
    itemsByConversation.set(item.conversationId, list)
  }
  const firstInboundAt = new Map<string, string>()
  const firstOutboundAfter = new Map<string, string>()
  let inboundVolume = 0
  for (const [conversationId, items] of itemsByConversation) {
    const inbound = items
      .filter((item) => item.direction === 'inbound')
      .sort((a, b) => a.remoteAt.localeCompare(b.remoteAt))
    const outbound = items
      .filter((item) => item.direction === 'outbound')
      .sort((a, b) => a.remoteAt.localeCompare(b.remoteAt))
    for (const item of inbound) if (inWindow(item.remoteAt)) inboundVolume += 1
    if (inbound[0]) firstInboundAt.set(conversationId, inbound[0].remoteAt)
    if (inbound[0]) {
      const reply = outbound.find((item) => item.remoteAt >= inbound[0]!.remoteAt)
      if (reply) firstOutboundAfter.set(conversationId, reply.remoteAt)
    }
  }
  // Cohort: conversations whose first eligible inbound lands in the window.
  const cohort = input.conversations.filter((conversation) => {
    const first = firstInboundAt.get(conversation.id)
    return first ? inWindow(first) : false
  })
  const cohortIds = new Set(cohort.map((conversation) => conversation.id))

  const firstResponseSamples: number[] = []
  for (const conversation of cohort) {
    const reply = firstOutboundAfter.get(conversation.id)
    if (reply) firstResponseSamples.push(minutes(firstInboundAt.get(conversation.id)!, reply))
  }
  const firstResponseMinutes: CareMeasure = {
    status: firstResponseSamples.length ? 'reported' : 'insufficient',
    value: median(firstResponseSamples),
    numerator: firstResponseSamples.length,
    denominator: cohort.length,
    sample: firstResponseSamples.length,
    median: median(firstResponseSamples),
    p90: percentile(
      [...firstResponseSamples].sort((a, b) => a - b),
      90,
    ),
    note: 'Minutes from first eligible inbound item to the first outbound reply after it, per conversation.',
  }

  const resolves = input.audit.filter(
    (row) =>
      row.action === 'resolve' && cohortIds.has(row.conversationId) && inWindow(row.createdAt),
  )
  const resolutionSamples: number[] = []
  const resolvedConversations = new Set<string>()
  for (const row of resolves) {
    if (resolvedConversations.has(row.conversationId)) continue
    resolvedConversations.add(row.conversationId)
    const first = firstInboundAt.get(row.conversationId)
    if (first) resolutionSamples.push(minutes(first, row.createdAt))
  }
  const resolutionMinutes: CareMeasure = {
    status: resolutionSamples.length ? 'reported' : 'insufficient',
    value: median(resolutionSamples),
    numerator: resolvedConversations.size,
    denominator: cohort.length,
    sample: resolutionSamples.length,
    median: median(resolutionSamples),
    p90: percentile(
      [...resolutionSamples].sort((a, b) => a - b),
      90,
    ),
    note: 'Minutes from first eligible inbound item to the first resolve action in the window, per conversation.',
  }

  const reopens = input.audit.filter((row) => row.action === 'reopen' && inWindow(row.createdAt))
  const reopenedConversations = new Set(reopens.map((row) => row.conversationId))
  const resolvedInWindow = new Set(
    input.audit
      .filter((row) => row.action === 'resolve' && inWindow(row.createdAt))
      .map((row) => row.conversationId),
  )
  const reopenRate: CareMeasure = {
    status: resolvedInWindow.size ? 'reported' : 'insufficient',
    value: resolvedInWindow.size ? reopenedConversations.size / resolvedInWindow.size : null,
    numerator: reopenedConversations.size,
    denominator: resolvedInWindow.size,
    sample: resolvedInWindow.size,
    median: null,
    p90: null,
    note: 'Conversations reopened in the window over conversations resolved in the window.',
  }

  const openConversations = input.conversations.filter(
    (conversation) =>
      OPEN_STATUSES.includes(conversation.status) && conversation.lastInboundAt != null,
  )
  const backlogSamples = openConversations.map((conversation) =>
    Math.max(0, minutes(String(conversation.lastInboundAt), input.now.toISOString())),
  )
  const backlogAgeMinutes: CareMeasure = {
    status: backlogSamples.length ? 'reported' : 'insufficient',
    value: median(backlogSamples),
    numerator: openConversations.length,
    denominator: openConversations.length,
    sample: backlogSamples.length,
    median: median(backlogSamples),
    p90: percentile(
      [...backlogSamples].sort((a, b) => a - b),
      90,
    ),
    note: 'Age at report time of conversations still open, from their last inbound item.',
  }

  const responded = cohort.filter((conversation) => firstOutboundAfter.has(conversation.id)).length
  const responseRate: CareMeasure = {
    status: cohort.length ? 'reported' : 'insufficient',
    value: cohort.length ? responded / cohort.length : null,
    numerator: responded,
    denominator: cohort.length,
    sample: cohort.length,
    median: null,
    p90: null,
    note: 'Cohort conversations with at least one outbound reply over all cohort conversations.',
  }

  let slaCompliance: CareMeasure
  const budgets = (input.slaPolicy?.firstResponse ?? {}) as Record<string, number>
  if (!input.slaPolicy || !Object.keys(budgets).length || !isUsableSchedule(input.businessHours)) {
    slaCompliance = {
      status: 'unavailable',
      value: null,
      numerator: 0,
      denominator: 0,
      sample: 0,
      median: null,
      p90: null,
      note: 'No SLA policy with first-response budgets and a usable business-hours schedule is recorded for this site, so compliance is unavailable rather than assumed.',
    }
  } else {
    let compliant = 0
    let assessed = 0
    for (const conversation of cohort) {
      const reply = firstOutboundAfter.get(conversation.id)
      const budget = budgets[conversation.priority] ?? budgets.normal
      if (!reply || typeof budget !== 'number') continue
      assessed += 1
      const used = businessMinutesBetween(
        input.businessHours,
        Date.parse(firstInboundAt.get(conversation.id)!),
        Date.parse(reply),
      )
      if (used != null && used <= budget) compliant += 1
    }
    slaCompliance = {
      status: assessed ? 'reported' : 'insufficient',
      value: assessed ? compliant / assessed : null,
      numerator: compliant,
      denominator: assessed,
      sample: assessed,
      median: null,
      p90: null,
      note: 'First response within the per-priority business-minutes budget over assessed cohort conversations.',
    }
  }

  return {
    source: 'first-party-inbox',
    window,
    timeZone: input.timeZone ?? input.businessHours?.timezone ?? 'UTC',
    exclusions,
    inboundVolume,
    measures: {
      firstResponseMinutes,
      resolutionMinutes,
      reopenRate,
      backlogAgeMinutes,
      responseRate,
      slaCompliance,
    },
  }
}

/* --------------------- recommendations (A33) ------------------- */

export interface RecommendationPost {
  externalPostId: string
  network: string
  publishedAt: string
  /** likes + comments + shares actually reported for the post. */
  engagement: number
  /** impressions, else views, else reach — the first denominator the network reports. */
  denominator: number
  denominatorMetric: string
}

export interface RecommendationBucket {
  hour: number
  samples: number
  meanRate: number | null
  shrunkRate: number | null
  minRate: number | null
  maxRate: number | null
  confidence: number | null
  insufficient: boolean
}

export interface RecommendationResult {
  status: 'reported' | 'insufficient'
  goal: 'engagement'
  timeZone: string
  shrinkageK: 5
  minSamples: 3
  eligiblePosts: number
  dateRange: { start: string | null; end: string | null }
  buckets: RecommendationBucket[]
  best: RecommendationBucket | null
  note: string
}

const RECOMMENDATION_NOTE =
  'Publish-time advice from this account’s own eligible history only. Rates are engagement over the first denominator the network reports (impressions, else views, else reach). Small samples are shrunk toward the account mean; buckets under the sample threshold are labeled insufficient and no pick is made from them. This is correlation in past posts, not causal lift.'

/**
 * Pure publish-time recommendation (A33): bucket the account's
 * own posts by local publish hour, shrink small buckets toward
 * the global mean (k = 5), and refuse to name a best hour until
 * a bucket holds at least 3 eligible posts.
 */
export function buildPublishTimeRecommendations(input: {
  posts: RecommendationPost[]
  timeZone?: string
}): RecommendationResult {
  const timeZone = input.timeZone ?? 'UTC'
  const hourOf = (iso: string): number => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        hourCycle: 'h23',
      }).formatToParts(new Date(iso))
      return Number(parts.find((part) => part.type === 'hour')?.value ?? 0)
    } catch {
      return new Date(iso).getUTCHours()
    }
  }
  const eligible = input.posts.filter(
    (post) => post.denominator > 0 && Number.isFinite(post.engagement),
  )
  const rates = eligible.map((post) => post.engagement / post.denominator)
  const globalMean = rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : 0
  const byHour = new Map<number, number[]>()
  for (const post of eligible) {
    const hour = hourOf(post.publishedAt)
    const list = byHour.get(hour) ?? []
    list.push(post.engagement / post.denominator)
    byHour.set(hour, list)
  }
  const K = 5
  const MIN = 3
  const buckets: RecommendationBucket[] = [...byHour.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, values]) => {
      const n = values.length
      const mean = values.reduce((sum, value) => sum + value, 0) / n
      return {
        hour,
        samples: n,
        meanRate: mean,
        shrunkRate: (n * mean + K * globalMean) / (n + K),
        minRate: Math.min(...values),
        maxRate: Math.max(...values),
        confidence: Number((n / (n + K)).toFixed(3)),
        insufficient: n < MIN,
      }
    })
  const eligibleBuckets = buckets.filter((bucket) => !bucket.insufficient)
  const best = eligibleBuckets.length
    ? eligibleBuckets.reduce((top, bucket) =>
        (bucket.shrunkRate ?? 0) > (top.shrunkRate ?? 0) ? bucket : top,
      )
    : null
  const sortedDates = eligible.map((post) => post.publishedAt).sort()
  return {
    status: best ? 'reported' : 'insufficient',
    goal: 'engagement',
    timeZone,
    shrinkageK: K,
    minSamples: MIN,
    eligiblePosts: eligible.length,
    dateRange: {
      start: sortedDates[0] ?? null,
      end: sortedDates[sortedDates.length - 1] ?? null,
    },
    buckets,
    best,
    note: RECOMMENDATION_NOTE,
  }
}

/* ------------------------- report shape ------------------------ */

export interface NetworkSection {
  network: string
  source: 'platform-reported'
  supportNote: string
  accounts: Array<{ id: string; displayName: string }>
  posts: Array<{
    externalPostId: string
    remoteId: string
    publishedAt: string | null
    metrics: Record<string, MetricCell>
  }>
  /** Per-network totals of latest cumulative values. Reach here is a sum of per-post reach — never unique people. */
  totals: Record<string, MetricCell>
  accountMetrics: Record<'followersCount' | 'postsCount', MetricCell>
}

export interface BenchmarkRow {
  label: string
  network: string
  source: 'own-profile' | 'public-metrics'
  followersCount: number | null
  postsCount: number | null
  observedAt: string | null
}

export interface AnalyticsReport {
  siteId: string
  window: AnalyticsWindow
  generatedAt: string
  sources: string
  platform: { status: 'reported' | 'unavailable'; reason?: string; networks: NetworkSection[] }
  care: CareSection
  firstParty:
    | { status: 'reported'; summary: AcquisitionSummary }
    | { status: 'unavailable'; reason: string }
  benchmarks: { own: BenchmarkRow[]; competitors: BenchmarkRow[]; note: string }
  recommendations: RecommendationResult
  settings: { weeklySummaryEnabled: boolean; xReadCapUsd: number | null }
}

const BENCHMARK_NOTE =
  'Benchmarks compare like-for-like public metrics only: followers and post counts for the owner’s own profiles (read through the same permitted public-metrics fetchers SOI-07 uses) against the public profiles SOI-07 watches. A metric a source does not return stays unavailable. No industry averages exist here and none are invented.'

function assertSiteInScope(scope: AnalyticsScope, siteId: string): void {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    throw new Error('Forbidden. You do not have operator access to this site.')
}

/**
 * Assemble the full report for one site and window from the
 * persisted snapshots, the inbox stores and the first-party
 * attribution loader. Snapshot reduction is latest-observation
 * per (post, metric): a platform restating its numbers adds a
 * row, and the report reads the newest — refreshes are
 * idempotent and never double-count (A30).
 */
export async function loadAnalyticsReport(
  payload: Payload,
  scope: AnalyticsScope,
  input: { siteId: string; window: AnalyticsWindow; now?: Date },
): Promise<AnalyticsReport> {
  assertSiteInScope(scope, input.siteId)
  const now = input.now ?? new Date()
  const { window } = input

  const accountsResult: any = await payload.find({
    collection: 'social-accounts' as never,
    where: { site: { equals: input.siteId } } as never,
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  const accounts = accountsResult.docs as any[]
  const accountIds = accounts.map((account) => String(account.id))
  const accountById = new Map(accounts.map((account) => [String(account.id), account]))

  const snapshotsResult: any = accountIds.length
    ? await payload.find({
        collection: 'social-metric-snapshots' as never,
        where: {
          and: [{ account: { in: accountIds } }, { observedAt: { less_than: window.end } }],
        } as never,
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      })
    : { docs: [] }
  const snapshots = snapshotsResult.docs as any[]

  // Latest observation per (post|profile, metric).
  const latest = new Map<string, any>()
  for (const row of snapshots) {
    const key = `${relationId(row.externalPost) || 'profile'}:${row.metric}`
    const current = latest.get(key)
    if (!current || String(row.observedAt) >= String(current.observedAt)) latest.set(key, row)
  }

  const postsResult: any = accountIds.length
    ? await payload.find({
        collection: 'external-posts' as never,
        where: {
          and: [
            { account: { in: accountIds } },
            { publishedAt: { greater_than_equal: window.start } },
            { publishedAt: { less_than: window.end } },
          ],
        } as never,
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      })
    : { docs: [] }
  const posts = postsResult.docs as any[]

  const networks = new Map<string, NetworkSection>()
  const sectionFor = (network: string): NetworkSection => {
    const existing = networks.get(network)
    if (existing) return existing
    const support = analyticsSupportFor(network)
    const section: NetworkSection = {
      network,
      source: 'platform-reported',
      supportNote: support.note,
      accounts: [],
      posts: [],
      totals: {},
      accountMetrics: {
        followersCount: unavailable('No profile observation has been recorded for this network.'),
        postsCount: unavailable('No profile observation has been recorded for this network.'),
      },
    }
    networks.set(network, section)
    return section
  }
  for (const account of accounts) {
    const section = sectionFor(String(account.network))
    section.accounts.push({
      id: String(account.id),
      displayName: String(account.displayName ?? ''),
    })
  }
  // Account-level metrics are per account; keep the freshest across the site's accounts per network.
  for (const account of accounts) {
    const section = sectionFor(String(account.network))
    for (const metric of ['followersCount', 'postsCount'] as const) {
      const row = snapshots
        .filter(
          (candidate) =>
            relationId(candidate.account) === String(account.id) &&
            !relationId(candidate.externalPost) &&
            candidate.metric === metric,
        )
        .sort((a, b) => String(b.observedAt).localeCompare(String(a.observedAt)))[0]
      if (!row) continue
      const current = section.accountMetrics[metric]
      if (
        current.status === 'unavailable' ||
        String(row.observedAt) >= (current.status === 'reported' ? current.observedAt : '')
      )
        section.accountMetrics[metric] = {
          status: 'reported',
          value: Number(row.value),
          observedAt: String(row.observedAt),
        }
    }
  }

  const recommendationPosts: RecommendationPost[] = []
  for (const post of posts) {
    const account = accountById.get(relationId(post.account))
    const network = String(account?.network ?? '')
    if (!network) continue
    const section = sectionFor(network)
    const support = analyticsSupportFor(network)
    const metrics: Record<string, MetricCell> = {}
    const values = new Map<string, number>()
    for (const metric of CANONICAL_METRICS) {
      if (!support.metrics.includes(metric)) {
        metrics[metric] = unavailable(`${network} does not report ${metric} through its API.`)
        continue
      }
      const row = latest.get(`${String(post.id)}:${metric}`)
      if (!row) {
        metrics[metric] = unavailable('Not yet observed for this post.')
        continue
      }
      metrics[metric] = {
        status: 'reported',
        value: Number(row.value),
        observedAt: String(row.observedAt),
      }
      values.set(metric, Number(row.value))
    }
    section.posts.push({
      externalPostId: String(post.id),
      remoteId: String(post.remoteId ?? ''),
      publishedAt: post.publishedAt ? String(post.publishedAt) : null,
      metrics,
    })
    const engagement =
      (values.get('likes') ?? 0) + (values.get('comments') ?? 0) + (values.get('shares') ?? 0)
    const denominatorMetric = ['impressions', 'views', 'reach'].find((metric) => values.has(metric))
    if (denominatorMetric && post.publishedAt)
      recommendationPosts.push({
        externalPostId: String(post.id),
        network,
        publishedAt: String(post.publishedAt),
        engagement,
        denominator: values.get(denominatorMetric)!,
        denominatorMetric,
      })
  }
  for (const section of networks.values()) {
    const support = analyticsSupportFor(section.network)
    for (const metric of CANONICAL_METRICS) {
      if (!support.metrics.includes(metric)) {
        section.totals[metric] = unavailable(
          `${section.network} does not report ${metric} through its API.`,
        )
        continue
      }
      let sum = 0
      let observedAt: string | null = null
      for (const post of section.posts) {
        const cell = post.metrics[metric]
        if (cell?.status === 'reported') {
          sum += cell.value
          if (!observedAt || cell.observedAt > observedAt) observedAt = cell.observedAt
        }
      }
      section.totals[metric] = observedAt
        ? { status: 'reported', value: sum, observedAt }
        : unavailable('No post in this window has an observation for this metric.')
    }
  }

  /* ------------------------------ care ------------------------------ */
  const conversationsResult: any = accountIds.length
    ? await payload.find({
        collection: 'social-conversations' as never,
        where: { account: { in: accountIds } } as never,
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      })
    : { docs: [] }
  const conversations = conversationsResult.docs as any[]
  const conversationIds = conversations.map((conversation) => String(conversation.id))
  const itemsResult: any = conversationIds.length
    ? await payload.find({
        collection: 'social-interaction-items' as never,
        where: { conversation: { in: conversationIds } } as never,
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      })
    : { docs: [] }
  const auditResult: any = conversationIds.length
    ? await payload.find({
        collection: 'social-inbox-audit' as never,
        where: {
          and: [
            { conversation: { in: conversationIds } },
            { action: { in: ['resolve', 'reopen'] } },
          ],
        } as never,
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      })
    : { docs: [] }
  const inboxSettingsResult: any = await payload.find({
    collection: 'social-inbox-settings' as never,
    where: { site: { equals: input.siteId } } as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const inboxSettings = inboxSettingsResult.docs[0] as any
  const care = computeCareMetrics({
    conversations: conversations.map((conversation) => ({
      id: String(conversation.id),
      status: String(conversation.status ?? ''),
      priority: String(conversation.priority ?? 'normal'),
      lastInboundAt: conversation.lastInboundAt ?? null,
    })),
    items: (itemsResult.docs as any[]).map((item) => ({
      conversationId: relationId(item.conversation),
      direction: String(item.direction ?? ''),
      remoteAt: String(item.remoteAt ?? ''),
      deleted: Boolean(item.deleted),
      moderationState: item.moderationState ?? null,
    })),
    audit: (auditResult.docs as any[]).map((row) => ({
      conversationId: relationId(row.conversation),
      action: String(row.action ?? ''),
      createdAt: String(row.createdAt ?? ''),
    })),
    window,
    now,
    slaPolicy: inboxSettings?.slaPolicy ?? null,
    businessHours: inboxSettings?.businessHours ?? null,
  })

  /* --------------------------- first-party --------------------------- */
  let firstParty: AnalyticsReport['firstParty']
  try {
    const summary = await loadAcquisitionReport(payload, input.siteId, window)
    firstParty = { status: 'reported', summary }
  } catch (error) {
    firstParty = {
      status: 'unavailable',
      reason: `First-party attribution could not be assembled: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  /* ---------------------------- benchmarks ---------------------------- */
  const own: BenchmarkRow[] = accounts.map((account) => {
    const section = networks.get(String(account.network))
    const followers = section?.accountMetrics.followersCount
    const postsCell = section?.accountMetrics.postsCount
    return {
      label: String(account.displayName ?? ''),
      network: String(account.network ?? ''),
      source: 'own-profile' as const,
      followersCount: followers?.status === 'reported' ? followers.value : null,
      postsCount: postsCell?.status === 'reported' ? postsCell.value : null,
      observedAt: followers?.status === 'reported' ? followers.observedAt : null,
    }
  })
  const observationsResult: any = await payload.find({
    collection: 'social-listening-observations' as never,
    where: {
      and: [{ site: { equals: input.siteId } }, { sourceKind: { equals: 'competitor-metrics' } }],
    } as never,
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  const latestObservation = new Map<string, any>()
  for (const row of observationsResult.docs as any[]) {
    const key = relationId(row.stream)
    const current = latestObservation.get(key)
    if (!current || String(row.remoteAt) >= String(current.remoteAt))
      latestObservation.set(key, row)
  }
  const competitors: BenchmarkRow[] = [...latestObservation.values()].map((row) => {
    const metrics = (row.metrics ?? {}) as Record<string, unknown>
    const num = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) ? value : null
    return {
      label: String(row.authorHandle ?? row.authorName ?? ''),
      network: String(row.network ?? ''),
      source: 'public-metrics' as const,
      followersCount: num(metrics.followersCount),
      postsCount: num(metrics.postsCount),
      observedAt: row.remoteAt ? String(row.remoteAt) : null,
    }
  })

  /* ----------------------------- settings ----------------------------- */
  const analyticsSettings = await getAnalyticsSettings(payload, input.siteId)

  const anyReported = [...networks.values()].some((section) =>
    Object.values(section.totals).some((cell) => cell.status === 'reported'),
  )
  return {
    siteId: input.siteId,
    window,
    generatedAt: now.toISOString(),
    sources:
      'Platform-reported numbers (each network’s own API definitions) and first-party numbers (this site’s consent-gated records) are labeled separately and never blended.',
    platform: {
      status: anyReported ? 'reported' : 'unavailable',
      ...(anyReported
        ? {}
        : {
            reason:
              'No platform metrics have been observed for this site in this window yet. Unavailable is reported, never zeros.',
          }),
      networks: [...networks.values()],
    },
    care,
    firstParty,
    benchmarks: { own, competitors, note: BENCHMARK_NOTE },
    recommendations: buildPublishTimeRecommendations({
      posts: recommendationPosts,
      timeZone: inboxSettings?.businessHours?.timezone,
    }),
    settings: analyticsSettings,
  }
}

/* ---------------------------- settings ---------------------------- */

export async function getAnalyticsSettings(
  payload: Payload,
  siteId: string,
): Promise<{ weeklySummaryEnabled: boolean; xReadCapUsd: number | null }> {
  const result: any = await payload.find({
    collection: 'social-analytics-settings' as never,
    where: { site: { equals: siteId } } as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const row = result.docs[0] as any
  if (!row) return { weeklySummaryEnabled: true, xReadCapUsd: null }
  return {
    weeklySummaryEnabled: row.weeklySummaryEnabled !== false,
    xReadCapUsd: typeof row.xReadCapUsd === 'number' ? row.xReadCapUsd : null,
  }
}

export async function updateAnalyticsSettings(
  payload: Payload,
  scope: AnalyticsScope,
  input: { siteId: string; weeklySummaryEnabled?: boolean; xReadCapUsd?: number | null },
): Promise<{ weeklySummaryEnabled: boolean; xReadCapUsd: number | null }> {
  assertSiteInScope(scope, input.siteId)
  const existing: any = await payload.find({
    collection: 'social-analytics-settings' as never,
    where: { site: { equals: input.siteId } } as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const data: Record<string, unknown> = { site: input.siteId }
  if (typeof input.weeklySummaryEnabled === 'boolean')
    data.weeklySummaryEnabled = input.weeklySummaryEnabled
  if (input.xReadCapUsd !== undefined) data.xReadCapUsd = input.xReadCapUsd
  if (existing.docs[0])
    await payload.update({
      collection: 'social-analytics-settings' as never,
      id: existing.docs[0].id,
      data: data as never,
      overrideAccess: true,
    })
  else
    await payload.create({
      collection: 'social-analytics-settings' as never,
      data: { weeklySummaryEnabled: true, ...data } as never,
      overrideAccess: true,
    })
  return getAnalyticsSettings(payload, input.siteId)
}

/* ------------------------- saved reports ------------------------- */

export async function saveAnalyticsReport(
  payload: Payload,
  scope: AnalyticsScope,
  input: { siteId: string; label: string; window: AnalyticsWindow; now?: Date },
): Promise<{ id: string; report: AnalyticsReport }> {
  const report = await loadAnalyticsReport(payload, scope, input)
  const created: any = await payload.create({
    collection: 'social-analytics-reports' as never,
    data: {
      site: input.siteId,
      label: input.label,
      config: { kind: 'saved', window: input.window },
      lastGeneratedAt: report.generatedAt,
      lastReport: report,
      createdBy: scope.actorId,
    } as never,
    overrideAccess: true,
  })
  return { id: String(created.id), report }
}

export async function listAnalyticsReports(
  payload: Payload,
  scope: AnalyticsScope,
  input: { siteId: string },
): Promise<any[]> {
  assertSiteInScope(scope, input.siteId)
  const result: any = await payload.find({
    collection: 'social-analytics-reports' as never,
    where: { site: { equals: input.siteId } } as never,
    sort: '-lastGeneratedAt',
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs as any[]
}

/* ------------------------- weekly summary ------------------------- */

export const isoWeekKey = (date: Date): string => {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7))
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export interface WeeklySummaryResult {
  siteId: string
  week: string
  reportId: string
  created: boolean
  skipped?: string
}

/**
 * The scheduled weekly summary (adopted default: ON). For every
 * site that has not turned it off, generate the trailing-7-day
 * report and store it as one durable summary row per site + ISO
 * week; repeated ticks converge on that row instead of piling
 * up duplicates. The payload is the aggregate report — counts
 * and rates only, no message content by construction.
 */
export async function runAnalyticsWeeklySummary(
  payload: Payload,
  input: { now?: Date; siteId?: string } = {},
): Promise<WeeklySummaryResult[]> {
  const now = input.now ?? new Date()
  const week = isoWeekKey(now)
  const window: AnalyticsWindow = {
    start: new Date(now.getTime() - 7 * 86_400_000).toISOString(),
    end: now.toISOString(),
  }
  const sites: any = await payload.find({
    collection: 'sites' as never,
    where: input.siteId ? ({ id: { equals: input.siteId } } as never) : ({} as never),
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  const systemScope: AnalyticsScope = {
    actorId: 'system',
    isGlobalOwner: true,
    authorizedSiteIds: [],
  }
  const results: WeeklySummaryResult[] = []
  for (const site of sites.docs as any[]) {
    const siteId = String(site.id)
    const settings = await getAnalyticsSettings(payload, siteId)
    if (!settings.weeklySummaryEnabled) {
      results.push({ siteId, week, reportId: '', created: false, skipped: 'weekly-summary-off' })
      continue
    }
    const report = await loadAnalyticsReport(payload, systemScope, { siteId, window, now })
    const label = `Weekly summary — ${week}`
    const existing: any = await payload.find({
      collection: 'social-analytics-reports' as never,
      where: {
        and: [{ site: { equals: siteId } }, { label: { equals: label } }],
      } as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (existing.docs[0]) {
      await payload.update({
        collection: 'social-analytics-reports' as never,
        id: existing.docs[0].id,
        data: { lastGeneratedAt: report.generatedAt, lastReport: report } as never,
        overrideAccess: true,
      })
      results.push({ siteId, week, reportId: String(existing.docs[0].id), created: false })
    } else {
      const created: any = await payload.create({
        collection: 'social-analytics-reports' as never,
        data: {
          site: siteId,
          label,
          config: { kind: 'weekly-summary', week, window },
          lastGeneratedAt: report.generatedAt,
          lastReport: report,
        } as never,
        overrideAccess: true,
      })
      results.push({ siteId, week, reportId: String(created.id), created: true })
    }
  }
  return results
}

/* ------------------------------- CSV ------------------------------- */

const csvCell = (value: unknown): string => {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * CSV export of the same report the screen shows — same
 * visibility, same honesty: unavailable cells export empty with
 * their reason in the detail column, never as 0.
 */
export function analyticsReportToCsv(report: AnalyticsReport): string {
  const lines: string[] = [['section', 'subject', 'metric', 'value', 'detail'].join(',')]
  const push = (section: string, subject: string, metric: string, value: unknown, detail: string) =>
    lines.push([section, subject, metric, value, detail].map(csvCell).join(','))
  for (const network of report.platform.networks) {
    for (const post of network.posts)
      for (const [metric, cell] of Object.entries(post.metrics))
        push(
          'platform-reported',
          `${network.network}/${post.remoteId}`,
          metric,
          cell.status === 'reported' ? cell.value : '',
          cell.status === 'reported'
            ? `observed ${cell.observedAt}; published ${post.publishedAt ?? ''}`
            : `unavailable: ${cell.reason}`,
        )
    for (const [metric, cell] of Object.entries(network.totals))
      push(
        'platform-reported-total',
        network.network,
        metric,
        cell.status === 'reported' ? cell.value : '',
        cell.status === 'reported'
          ? metric === 'reach'
            ? 'sum of per-post reach in this network — not unique people'
            : 'sum of latest per-post values in this network'
          : `unavailable: ${cell.reason}`,
      )
    for (const metric of ['followersCount', 'postsCount'] as const) {
      const cell = network.accountMetrics[metric]
      push(
        'platform-reported-profile',
        network.network,
        metric,
        cell.status === 'reported' ? cell.value : '',
        cell.status === 'reported' ? `observed ${cell.observedAt}` : `unavailable: ${cell.reason}`,
      )
    }
  }
  const care = report.care
  push(
    'inbox-care',
    'site',
    'inboundVolume',
    care.inboundVolume,
    `window ${care.window.start}..${care.window.end}; exclusions deleted=${care.exclusions.deletedItems} removed=${care.exclusions.removedItems} notes=${care.exclusions.staffNotes}`,
  )
  for (const [name, measure] of Object.entries(care.measures))
    push(
      'inbox-care',
      'site',
      name,
      measure.status === 'reported' ? measure.value : '',
      `${measure.status}; numerator=${measure.numerator} denominator=${measure.denominator} sample=${measure.sample} median=${measure.median ?? ''} p90=${measure.p90 ?? ''}; ${measure.note ?? ''}`,
    )
  if (report.firstParty.status === 'reported') {
    for (const campaign of report.firstParty.summary.campaigns)
      push(
        'first-party',
        campaign.campaign,
        'attributedJoins',
        campaign.attributedJoins.firstTouch,
        `first-touch joins; last-non-direct ${campaign.attributedJoins.lastNonDirect}; arrivals ${campaign.arrivals.touches}; join conversion ${campaign.joinConversionRate ?? 'unavailable'}`,
      )
  } else push('first-party', 'site', 'attribution', '', `unavailable: ${report.firstParty.reason}`)
  for (const row of [...report.benchmarks.own, ...report.benchmarks.competitors]) {
    push(
      'benchmark',
      `${row.network}/${row.label}`,
      'followersCount',
      row.followersCount ?? '',
      row.followersCount == null
        ? 'unavailable'
        : `observed ${row.observedAt ?? ''}; source ${row.source}`,
    )
    push(
      'benchmark',
      `${row.network}/${row.label}`,
      'postsCount',
      row.postsCount ?? '',
      row.postsCount == null
        ? 'unavailable'
        : `observed ${row.observedAt ?? ''}; source ${row.source}`,
    )
  }
  for (const bucket of report.recommendations.buckets)
    push(
      'recommendation',
      `hour-${bucket.hour}`,
      'engagementRate',
      bucket.insufficient ? '' : bucket.shrunkRate,
      `samples=${bucket.samples} mean=${bucket.meanRate ?? ''} range=${bucket.minRate ?? ''}..${bucket.maxRate ?? ''} confidence=${bucket.confidence ?? ''}${bucket.insufficient ? '; insufficient' : ''}; correlation only, not causal lift`,
    )
  return lines.join('\n') + '\n'
}
