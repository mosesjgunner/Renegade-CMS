/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Payload } from 'payload'

import type { NormalizedAnalytics, SocialNetwork, SocialProviderAdapter } from './contracts'
import { listeningMetricsSourceFor } from './listening'
import { credentialsForSocialAccount, socialProviderFor } from './provider-runtime'

/**
 * SOI-09 — analytics ingestion (charter §7 SOI-09; gates A30–A33;
 * pre-clear adopted 2026-12-23).
 *
 * The support matrix below is the honesty core of the pass. It
 * records, per network, exactly which canonical metrics that
 * network's coded adapter genuinely returns from the platform's
 * official API — read off the adapters, not their marketing:
 *
 * - facebook reads post_impressions, post_impressions_unique
 *   (→ reach), post_clicks and reactions (→ likes). It reports
 *   views/saves as 0 because it never asks for them; those are
 *   NOT supported and are never snapshotted.
 * - instagram reads impressions, reach, likes, comments, shares
 *   and saved. Clicks are never requested → unsupported.
 * - linkedin reads uniqueImpressionsCount (→ impressions),
 *   clickCount, like/comment/share counts. Its `reach` field is
 *   the SAME uniqueImpressions number aliased — not a distinct
 *   LinkedIn metric — so reach is unsupported here, by ruling.
 * - pinterest reads IMPRESSION, OUTBOUND_CLICK (→ clicks) and
 *   SAVE (→ saves). The adapter also mis-maps PIN_CLICK → likes
 *   and SAVE → shares; the matrix takes neither.
 * - threads reads views, likes, replies (→ comments) and
 *   reposts+quotes (→ shares). The adapter aliases views into
 *   impressions and reach; the matrix takes views only.
 * - bluesky / mastodon return real like/reply/repost counts and
 *   hard-zero everything else; only the real counts are taken.
 * - discord / telegram had hard-zero fetchAnalytics stubs; the
 *   stubs are deleted and both networks are unsupported — no
 *   per-post metrics API exists for this adapter shape.
 * - tiktok / x / youtube have no fetchAnalytics at all →
 *   unsupported, never faked. X additionally carries the Dec 18
 *   ruling: its reads are pay-per-use and stay off until the
 *   owner records a hard cap (requiresOwnerCap).
 *
 * A metric outside the matrix is never written. A snapshot row
 * therefore always holds a real measured value, and a metric
 * with no row is `unavailable` in the report — never zero (A30).
 */

export type AnalyticsMetricKey =
  | 'impressions'
  | 'reach'
  | 'views'
  | 'clicks'
  | 'likes'
  | 'comments'
  | 'shares'
  | 'saves'

export type AccountMetricKey = 'followersCount' | 'postsCount'

export interface AnalyticsSupport {
  /** Canonical per-post metrics this network genuinely returns; empty = no adapter. */
  metrics: readonly AnalyticsMetricKey[]
  /** Metered reads stay off until the owner records a hard cap (Dec 18 ruling). */
  requiresOwnerCap?: boolean
  note: string
}

const NO_ADAPTER =
  'No metrics adapter exists for this network today; its numbers are unavailable, never estimated.'

export const ANALYTICS_SUPPORT: Readonly<Record<string, AnalyticsSupport>> = {
  facebook: {
    metrics: ['impressions', 'reach', 'clicks', 'likes'],
    note: 'Meta post insights: impressions, unique impressions (reach), clicks, reactions.',
  },
  instagram: {
    metrics: ['impressions', 'reach', 'likes', 'comments', 'shares', 'saves'],
    note: 'Meta media insights: impressions, reach, likes, comments, shares, saved.',
  },
  linkedin: {
    metrics: ['impressions', 'clicks', 'likes', 'comments', 'shares'],
    note: 'LinkedIn share statistics: unique impressions, clicks, likes, comments, shares. Reach is the impressions number aliased by the adapter and is not reported as a distinct metric.',
  },
  pinterest: {
    metrics: ['impressions', 'clicks', 'saves'],
    note: 'Pinterest pin analytics: impressions, outbound clicks, saves.',
  },
  threads: {
    metrics: ['views', 'likes', 'comments', 'shares'],
    note: 'Threads insights: views, likes, replies, reposts + quotes. Views are not relabeled as impressions or reach.',
  },
  bluesky: {
    metrics: ['likes', 'comments', 'shares'],
    note: 'Bluesky post record: like, reply, repost + quote counts. Impressions/reach/views/clicks/saves are not exposed.',
  },
  mastodon: {
    metrics: ['likes', 'comments', 'shares'],
    note: 'Mastodon status record: favourites, replies, reblogs. Impressions/reach/views/clicks/saves are not tracked by instances.',
  },
  x: { metrics: [], requiresOwnerCap: true, note: NO_ADAPTER },
  tiktok: { metrics: [], note: NO_ADAPTER },
  youtube: { metrics: [], note: NO_ADAPTER },
  discord: { metrics: [], note: NO_ADAPTER },
  telegram: { metrics: [], note: NO_ADAPTER },
  activitypub: { metrics: [], note: NO_ADAPTER },
  'google-business': { metrics: [], note: NO_ADAPTER },
  whatsapp: { metrics: [], note: NO_ADAPTER },
  manual: { metrics: [], note: NO_ADAPTER },
}

export const analyticsSupportFor = (network: string): AnalyticsSupport =>
  ANALYTICS_SUPPORT[network] ?? { metrics: [], note: NO_ADAPTER }

/** Networks the poll planner never plans: no adapter, by construction. */
export const isAnalyticsPlannable = (network: string): boolean =>
  analyticsSupportFor(network).metrics.length > 0

export interface AnalyticsPollPlan {
  accountId: string
  network: string
  action: 'poll' | 'skip'
  reason: string
}

/**
 * The poll planner (pure). An account is planned only when its
 * network has a real adapter. X is never planned: it has no
 * adapter, and its metered reads additionally stay off until the
 * owner records a hard cap — the plan says which reason applies
 * so the surface never has to guess.
 */
export function planAnalyticsPolls(input: {
  accounts: Array<{ id: string; network: string; siteId?: string | null }>
  settingsBySite?: Map<string, { xReadCapUsd?: number | null }>
}): AnalyticsPollPlan[] {
  return input.accounts.map((account) => {
    const support = analyticsSupportFor(account.network)
    if (support.metrics.length > 0)
      return {
        accountId: account.id,
        network: account.network,
        action: 'poll' as const,
        reason: 'adapter-supported',
      }
    if (support.requiresOwnerCap) {
      const cap = account.siteId ? input.settingsBySite?.get(account.siteId)?.xReadCapUsd : null
      return {
        accountId: account.id,
        network: account.network,
        action: 'skip' as const,
        reason:
          cap == null
            ? 'owner-cap-required: X reads are pay-per-use and stay off until the owner records a hard cap.'
            : 'no-adapter: X has no metrics adapter today, so its numbers stay unavailable even with a cap recorded.',
      }
    }
    return {
      accountId: account.id,
      network: account.network,
      action: 'skip' as const,
      reason: `no-adapter: ${support.note}`,
    }
  })
}

const relationId = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' ? (value as Record<string, any>) : {}

export interface AnalyticsIngestResult {
  accountId: string
  network: string
  status: 'ok' | 'unavailable' | 'failed'
  reason?: string
  postsPolled: number
  snapshotsWritten: number
}

/** Injectable adapter seam for tests; production resolves through provider-runtime. */
export type AnalyticsAdapterResolver = (
  network: SocialNetwork,
  account: any,
) => SocialProviderAdapter | null | undefined

const defaultAdapterResolver: AnalyticsAdapterResolver = (network, account) => {
  const credentials = credentialsForSocialAccount(
    typeof account?.connectionReference === 'string' ? account.connectionReference : null,
  )
  return socialProviderFor(network, {
    credentialHealth: account?.credentialHealth,
    credentialsResolved: Boolean(credentials && Object.keys(credentials).length),
  })
}

async function writeSnapshot(
  payload: Payload,
  data: Record<string, unknown>,
): Promise<'created' | 'updated'> {
  const existing: any = await payload.find({
    collection: 'social-metric-snapshots' as never,
    where: { dedupeKey: { equals: data.dedupeKey } } as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) {
    await payload.update({
      collection: 'social-metric-snapshots' as never,
      id: existing.docs[0].id,
      data: data as never,
      overrideAccess: true,
    })
    return 'updated'
  }
  await payload.create({
    collection: 'social-metric-snapshots' as never,
    data: data as never,
    overrideAccess: true,
  })
  return 'created'
}

/**
 * Poll one account: every provider-api delivery on it is read
 * through the coded adapter, and only support-matrix metrics are
 * snapshotted. Restatement discipline: a poll at a new
 * observation instant writes new rows (history is never
 * rewritten); re-running the SAME poll (same instant) converges
 * on the dedupeKey instead of duplicating. The read model takes
 * the latest observation per (post, metric), so a platform
 * restating its numbers never double-counts.
 *
 * The account's own public profile (followers / posts) is read
 * through the same registered public-metrics fetcher SOI-07
 * uses for competitor watching, when one is registered for the
 * network and a handle is recorded on the account — a genuine
 * like-for-like source for benchmarks. No handle on file, no
 * read: the profile numbers stay unavailable rather than
 * guessed.
 */
export async function ingestAccountAnalytics(
  payload: Payload,
  account: any,
  input: { now?: Date; resolveAdapter?: AnalyticsAdapterResolver } = {},
): Promise<AnalyticsIngestResult> {
  const now = input.now ?? new Date()
  const observedAt = now.toISOString()
  const accountId = relationId(account)
  const network = String(account.network ?? '')
  const siteId = relationId(account.site)
  const support = analyticsSupportFor(network)
  const base: AnalyticsIngestResult = {
    accountId,
    network,
    status: 'ok',
    postsPolled: 0,
    snapshotsWritten: 0,
  }
  if (!isAnalyticsPlannable(network))
    return {
      ...base,
      status: 'unavailable',
      reason: support.requiresOwnerCap
        ? 'X reads are pay-per-use and stay off until the owner records a hard cap; X also has no metrics adapter today.'
        : support.note,
    }

  const adapter = (input.resolveAdapter ?? defaultAdapterResolver)(
    network as SocialNetwork,
    account,
  )
  if (!adapter || typeof adapter.fetchAnalytics !== 'function')
    return {
      ...base,
      status: 'unavailable',
      reason:
        'The connection has not earned a live adapter (verified credential health plus resolvable credentials are required); metrics stay unavailable rather than assisted.',
    }

  const credentials = credentialsForSocialAccount(
    typeof account.connectionReference === 'string' ? account.connectionReference : null,
  )
  const authContext = {
    accountId,
    accountHandle: String(account.displayName ?? ''),
    externalAccountId: account.externalAccountId,
    network: network as SocialNetwork,
    credentials: (credentials ?? {}) as Record<string, string>,
  }

  const posts: any = await payload.find({
    collection: 'external-posts' as never,
    where: {
      and: [{ account: { equals: accountId } }, { deliveryMethod: { equals: 'provider-api' } }],
    } as never,
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })

  let failures = 0
  for (const post of posts.docs as any[]) {
    let analytics: NormalizedAnalytics
    try {
      analytics = await adapter.fetchAnalytics(String(post.remoteId), authContext)
    } catch {
      failures += 1
      continue
    }
    base.postsPolled += 1
    for (const metric of support.metrics) {
      const value = analytics.metrics[metric]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      await writeSnapshot(payload, {
        site: siteId,
        account: accountId,
        externalPost: String(post.id),
        network,
        metric,
        value,
        valueKind: 'cumulative',
        dimension: 'unknown',
        publishedAt: post.publishedAt ?? undefined,
        observedAt,
        dedupeKey: `post:${accountId}:${String(post.remoteId)}:${metric}:${observedAt}`,
        raw: analytics.rawPlatformMetrics ?? {},
      })
      base.snapshotsWritten += 1
    }
  }

  // Own public profile (followers / posts), like-for-like with the
  // competitor benchmarks SOI-07 collects.
  const fetcher = listeningMetricsSourceFor(network)
  const handle = String(
    record(account.capabilities).handle ?? record(account.capabilities).username ?? '',
  ).trim()
  if (fetcher && handle) {
    try {
      const profile = await fetcher({
        account,
        handle,
        credentials: (credentials ?? {}) as Record<string, any>,
      })
      for (const metric of ['followersCount', 'postsCount'] as AccountMetricKey[]) {
        const value = profile[metric]
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        await writeSnapshot(payload, {
          site: siteId,
          account: accountId,
          network,
          metric,
          value,
          valueKind: 'cumulative',
          dimension: 'unknown',
          observedAt,
          dedupeKey: `profile:${accountId}:${metric}:${observedAt}`,
          raw: profile,
        })
        base.snapshotsWritten += 1
      }
    } catch {
      // A failed profile read writes nothing; the numbers stay
      // unavailable rather than stale-presented.
    }
  }

  if (failures > 0 && base.postsPolled === 0)
    return { ...base, status: 'failed', reason: 'Every provider read failed for this account.' }
  return base
}

export interface AnalyticsSweepSummary {
  accountsPlanned: number
  accountsSkipped: number
  results: AnalyticsIngestResult[]
  plans: AnalyticsPollPlan[]
}

/**
 * The 6-hourly sweep: plan every connected account (bounded),
 * ingest the planned ones, and report the skips with their
 * reasons. Skips are data, not silence — the panel shows why a
 * network produced nothing.
 */
export async function sweepDueAnalyticsPolls(
  payload: Payload,
  input: { now?: Date; resolveAdapter?: AnalyticsAdapterResolver; limit?: number } = {},
): Promise<AnalyticsSweepSummary> {
  const now = input.now ?? new Date()
  const accounts: any = await payload.find({
    collection: 'social-accounts' as never,
    where: {} as never,
    limit: input.limit ?? 200,
    depth: 0,
    overrideAccess: true,
  })
  const docs = accounts.docs as any[]
  const siteIds = [...new Set(docs.map((account) => relationId(account.site)).filter(Boolean))]
  const settingsBySite = new Map<string, { xReadCapUsd?: number | null }>()
  if (siteIds.length) {
    const settings: any = await payload.find({
      collection: 'social-analytics-settings' as never,
      where: { site: { in: siteIds } } as never,
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    for (const row of settings.docs as any[])
      settingsBySite.set(relationId(row.site), { xReadCapUsd: row.xReadCapUsd ?? null })
  }
  const plans = planAnalyticsPolls({
    accounts: docs.map((account) => ({
      id: relationId(account),
      network: String(account.network ?? ''),
      siteId: relationId(account.site),
    })),
    settingsBySite,
  })
  const results: AnalyticsIngestResult[] = []
  for (const plan of plans) {
    if (plan.action !== 'poll') continue
    const account = docs.find((row) => relationId(row) === plan.accountId)
    results.push(
      await ingestAccountAnalytics(payload, account, { now, resolveAdapter: input.resolveAdapter }),
    )
  }
  return {
    accountsPlanned: plans.filter((plan) => plan.action === 'poll').length,
    accountsSkipped: plans.filter((plan) => plan.action === 'skip').length,
    results,
    plans,
  }
}
