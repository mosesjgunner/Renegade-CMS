import { queueJobGuarded } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import { safeFetch } from '../core/external-boundary'
import { socialFetch } from './dispatch-boundary'
import { sanitizeInboundBody } from './inbound'
import { computeInboundCapabilitySnapshot } from './inbound-capabilities'
import { credentialsForSocialAccount } from './provider-runtime'
import { readReleaseSettingsRow, settingsFromRow } from './release'

/**
 * SOI-07 — social listening, streams, brand and reputation
 * (charter §7 SOI-07; gates A23–A26; pre-clear adopted
 * 2026-12-22 with Matthew's sharpening: "listen to the best of
 * our current ability").
 *
 * The sharpening is the design: coverage is MAXIMAL within honest
 * means — every legitimate channel that exists is built (owned
 * mentions riding the SOI-02 projection, documented provider
 * search, RSS through safeFetch, public-metrics snapshots,
 * first-party community aggregates, the X notification-email
 * candidate, a licensed-connector contract). The pre-clear's
 * limits are honesty rules, not capability limits:
 *
 *   - no scrapers, no grey bridges, no restricted research APIs;
 *   - coverage is labeled per stream and `no-results` is never
 *     conflated with `unavailable` (A23);
 *   - an observation is NOT an inbox conversation and never
 *     becomes an unsolicited DM or any outbound action — it can
 *     only LINK to an inbox item that is already genuinely
 *     replyable through an authorized channel;
 *   - private content never enters listening: public and owned
 *     surfaces only, and interaction items are read with
 *     visibility = public;
 *   - metered listening runs only under a recorded owner hard
 *     cap through the §9 spend ledger — no cap, no paid query
 *     (A26). X inbound stays off until the owner sets the cap;
 *     the notification-email candidate is the unmetered route
 *     and is labeled `unverified-candidate` until live proof;
 *   - competitor watching is permitted public metrics only —
 *     no identity harvesting, no audience inference;
 *   - sentiment is a local heuristic labeled with confidence,
 *     and `unknown` below the confidence floor — never invented;
 *   - alerts obey durable caps and silence (A25); anomaly
 *     alerts require sufficient history, sparse baselines stay
 *     quiet;
 *   - no $8/$14 tier gates live here — packaging is SOI-12.
 */

export type ListeningScope = {
  actorId: string
  isGlobalOwner: boolean
  /** Site ids the operator may see; empty + not global owner = nothing. */
  authorizedSiteIds: string[]
}

export const LISTENING_KINDS = [
  'owned-mentions',
  'keyword-search',
  'account-search',
  'rss-feed',
  'x-notification-email',
  'competitor-metrics',
  'community-trends',
  'licensed-connector',
] as const
export type ListeningKind = (typeof LISTENING_KINDS)[number]

export type ListeningSyncStatus = 'ok' | 'no-results' | 'unavailable' | 'cost-blocked' | 'error'

export type ListeningItem = {
  remoteId?: string
  authorName?: string
  authorHandle?: string
  authorUrl?: string
  body?: string
  sourceUrl?: string
  remoteAt: string
  metrics?: Record<string, unknown>
  replyable?: boolean
  inboxItemId?: string
  evidenceLevel?: 'provider-verified' | 'operator-reported' | 'unverified-candidate'
}

const id = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}
const dayKey = (date: Date): string => date.toISOString().slice(0, 10)
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/* ------------------------- query discipline ------------------------ */

export type ListeningQuery = {
  terms: string[]
  exclusions: string[]
  accounts: string[]
  hashtags: string[]
  language?: string
}

export const LISTENING_QUERY_LIMITS = {
  maxTerms: 10,
  maxExclusions: 10,
  maxAccounts: 10,
  maxHashtags: 10,
  maxTermChars: 120,
} as const

/**
 * Bounded query syntax (charter SOI-07): plain terms, quoted
 * phrases and exclusions only. No regex, no provider operator
 * syntax, no boolean nesting — a query an operator can read is a
 * query an operator can audit. Anything outside the bounds is
 * refused at save time, never silently rewritten.
 */
export function normalizeListeningQuery(raw: unknown): ListeningQuery {
  const source = record(raw)
  const cleanList = (value: unknown, limit: number, label: string): string[] => {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value)) throw new Error(`Listening query ${label} must be a list.`)
    const out: string[] = []
    for (const entry of value) {
      const term = String(entry ?? '').trim()
      if (!term) continue
      if (term.length > LISTENING_QUERY_LIMITS.maxTermChars)
        throw new Error(
          `Listening query ${label} entries are capped at ${LISTENING_QUERY_LIMITS.maxTermChars} characters.`,
        )
      if (/[{}[\]\\^$*+?()|]/.test(term.replace(/"/g, '')))
        throw new Error(
          `Listening query ${label} uses unsupported operator syntax; plain terms, quoted phrases and exclusions only.`,
        )
      out.push(term)
    }
    if (out.length > limit)
      throw new Error(`Listening query ${label} is capped at ${limit} entries.`)
    return out
  }
  const query: ListeningQuery = {
    terms: cleanList(source.terms, LISTENING_QUERY_LIMITS.maxTerms, 'terms'),
    exclusions: cleanList(source.exclusions, LISTENING_QUERY_LIMITS.maxExclusions, 'exclusions'),
    accounts: cleanList(source.accounts, LISTENING_QUERY_LIMITS.maxAccounts, 'accounts'),
    hashtags: cleanList(source.hashtags, LISTENING_QUERY_LIMITS.maxHashtags, 'hashtags'),
  }
  if (typeof source.language === 'string' && source.language.trim())
    query.language = source.language.trim().slice(0, 12)
  return query
}

/** Provider search string for the bounded query (terms ANDed, exclusions negated). */
export function listeningQueryToSearchString(query: ListeningQuery): string {
  const parts: string[] = []
  for (const term of query.terms) parts.push(term.includes(' ') ? `"${term}"` : term)
  for (const tag of query.hashtags) parts.push(tag.startsWith('#') ? tag : `#${tag}`)
  for (const account of query.accounts) parts.push(`from:${account.replace(/^@/, '')}`)
  for (const exclusion of query.exclusions)
    parts.push(exclusion.includes(' ') ? `-"${exclusion}"` : `-${exclusion}`)
  return parts.join(' ')
}

/* --------------------- dedupe and clustering ----------------------- */

const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|dclid$|ref$|ref_src$|mc_cid$|mc_eid$)/i

/** Canonical URL for clustering: tracking parameters, fragments and cosmetic variance removed. */
export function canonicalListeningUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const url = new URL(raw.trim())
    url.hash = ''
    url.protocol = url.protocol.toLowerCase()
    url.hostname = url.hostname.toLowerCase()
    for (const key of [...url.searchParams.keys()])
      if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key)
    url.searchParams.sort()
    if (url.pathname.length > 1 && url.pathname.endsWith('/'))
      url.pathname = url.pathname.replace(/\/+$/, '')
    return url.toString()
  } catch {
    return null
  }
}

/**
 * Cross-stream cluster identity (A24): the same item seen by
 * several streams shares one cluster key, so volume counts dedupe
 * on it and a cross-post never inflates into a fake trend.
 */
export function listeningClusterKey(item: {
  network?: string
  remoteId?: string
  sourceUrl?: string
}): string {
  const canonical = canonicalListeningUrl(item.sourceUrl)
  if (canonical) return `url:${sha256(canonical)}`
  return `obj:${sha256(`${item.network ?? ''}:${item.remoteId ?? ''}`)}`
}

/** Per-stream dedupe identity: provider/source ID first, canonical URL hash when the source gives none. */
export function listeningDedupeKey(item: {
  network?: string
  remoteId?: string
  sourceUrl?: string
}): string {
  if (item.remoteId) return `id:${item.network ?? ''}:${item.remoteId}`
  return listeningClusterKey(item)
}

/* ---------------------------- sentiment ---------------------------- */

const POSITIVE_WORDS = new Set(
  'love loved great excellent amazing awesome fantastic wonderful brilliant happy glad thrilled delighted perfect best good nice helpful thanks thank brilliant superb outstanding enjoy enjoyed recommend recommended beautiful easy fast reliable quality win winner success successful impressive favorite favourite lovely pleasant smooth sturdy'.split(
    ' ',
  ),
)
const NEGATIVE_WORDS = new Set(
  'hate hated terrible awful horrible worst bad poor disappointing disappointed broken broke bug bugs crash crashed slow expensive refund angry frustrated frustration annoying useless waste scam fraud fail failed failure problem problems issue issues wrong missing late delayed cancel cancelled rude dirty cold'.split(
    ' ',
  ),
)

/**
 * Deterministic local sentiment heuristic. Deliberately small and
 * honest: the label ships with its confidence, and below the
 * confidence floor the answer is `unknown` — a guess is never
 * dressed up as a reading (pre-clear §6). No external model is
 * called with listening content.
 */
export function scoreListeningSentiment(text: unknown): {
  label: 'positive' | 'neutral' | 'negative' | 'unknown'
  confidence: number | null
} {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z\s']/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  let pos = 0
  let neg = 0
  for (const word of words) {
    if (POSITIVE_WORDS.has(word)) pos += 1
    if (NEGATIVE_WORDS.has(word)) neg += 1
  }
  const signals = pos + neg
  if (signals === 0) return { label: 'unknown', confidence: null }
  const confidence = Math.min(1, signals / 6)
  if (confidence < 0.34) return { label: 'unknown', confidence: null }
  const score = (pos - neg) / signals
  if (score > 0.15) return { label: 'positive', confidence }
  if (score < -0.15) return { label: 'negative', confidence }
  return { label: 'neutral', confidence }
}

/* ------------------------- anomaly detection ----------------------- */

export type AnomalyResult =
  | { anomaly: true; baselineMean: number; threshold: number; baselineDays: number }
  | { anomaly: false; reason: 'insufficient-history' | 'within-baseline'; baselineDays: number }

/**
 * Volume anomaly on sufficient history only (A25): the baseline
 * needs at least `minBaselineDays` of daily counts before a spike
 * can mean anything; a sparse baseline stays quiet instead of
 * crying wolf. The threshold is the stricter of mean × multiplier
 * and mean + 3, and a spike must also clear a small absolute floor.
 */
export function detectListeningVolumeAnomaly(
  dailyCounts: number[],
  todayCount: number,
  config: { minBaselineDays?: number; multiplier?: number } = {},
): AnomalyResult {
  const minBaselineDays = config.minBaselineDays ?? 7
  const multiplier = config.multiplier ?? 3
  const baseline = dailyCounts.filter((count) => Number.isFinite(count) && count >= 0)
  if (baseline.length < minBaselineDays)
    return { anomaly: false, reason: 'insufficient-history', baselineDays: baseline.length }
  const mean = baseline.reduce((sum, count) => sum + count, 0) / baseline.length
  const threshold = Math.max(mean * multiplier, mean + 3)
  if (todayCount >= 5 && todayCount > threshold)
    return { anomaly: true, baselineMean: mean, threshold, baselineDays: baseline.length }
  return { anomaly: false, reason: 'within-baseline', baselineDays: baseline.length }
}

/* ------------------------------ RSS -------------------------------- */

export type RssItem = {
  remoteId: string
  title: string
  link: string
  publishedAt: string
  summary: string
  author?: string
}

const stripTags = (text: string): string =>
  sanitizeInboundBody(
    text
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'"),
  )

const tagText = (block: string, tag: string): string => {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
  return match ? stripTags(match[1]) : ''
}
const tagAttr = (block: string, tag: string, attr: string): string => {
  const match = block.match(new RegExp(`<${tag}[^>]*${attr}="([^"]+)"`, 'i'))
  return match ? match[1] : ''
}

/**
 * Bounded RSS/Atom parser. Feeds are untrusted input: item count
 * and field sizes are capped, markup is stripped, and a document
 * that yields no items is a parse failure (the caller reports the
 * source `unavailable` rather than a fake zero — A23).
 */
export function parseListeningFeed(xml: string, maxItems = 50): RssItem[] {
  if (typeof xml !== 'string' || xml.length === 0) throw new Error('Feed body was empty.')
  const items: RssItem[] = []
  const itemBlocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? []
  for (const block of itemBlocks.slice(0, maxItems)) {
    const link = tagText(block, 'link')
    const guid = tagText(block, 'guid')
    const title = tagText(block, 'title')
    const publishedRaw = tagText(block, 'pubDate') || tagText(block, 'dc:date')
    const published = Date.parse(publishedRaw)
    items.push({
      remoteId: guid || link || sha256(`${title}:${publishedRaw}`),
      title,
      link,
      publishedAt: Number.isFinite(published)
        ? new Date(published).toISOString()
        : new Date(0).toISOString(),
      summary: tagText(block, 'description'),
      author: tagText(block, 'dc:creator') || tagText(block, 'author') || undefined,
    })
  }
  if (items.length === 0) {
    const entryBlocks = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? []
    for (const block of entryBlocks.slice(0, maxItems)) {
      const link = tagAttr(block, 'link', 'href') || tagText(block, 'link')
      const title = tagText(block, 'title')
      const publishedRaw = tagText(block, 'published') || tagText(block, 'updated')
      const published = Date.parse(publishedRaw)
      items.push({
        remoteId: tagText(block, 'id') || link || sha256(`${title}:${publishedRaw}`),
        title,
        link,
        publishedAt: Number.isFinite(published)
          ? new Date(published).toISOString()
          : new Date(0).toISOString(),
        summary: tagText(block, 'summary') || tagText(block, 'content'),
        author: tagText(tagText(block, 'author') ? block : '', 'name') || undefined,
      })
    }
  }
  if (items.length === 0) throw new Error('Feed contained no readable items or entries.')
  return items
}

/* --------------------- X notification-email ------------------------ */

export type XNotificationEmail = { from: string; subject: string; body: string }

export type XNotificationParse =
  | { accepted: true; item: ListeningItem; matchedSender: string }
  | { accepted: false; reason: string }

/**
 * The X notification-email candidate (pre-clear §3, adopted with
 * the sharpening — the candidate is IN, clearly marked): X's own
 * notification emails are the unmetered route to X mentions while
 * paid inbound stays off until the owner sets a cap. The route is
 * honest about what it is — email is not the provider API, so
 * every observation it produces is `unverified-candidate` until a
 * live account proves the route. Senders are allowlisted per
 * stream; anything else is refused, never parsed hopefully.
 */
export function parseXNotificationEmail(
  email: XNotificationEmail,
  allowlist: string[],
): XNotificationParse {
  const from = String(email.from ?? '').toLowerCase()
  const sender = allowlist
    .map((entry) => entry.toLowerCase().trim())
    .find((entry) => entry && from.includes(entry))
  if (!sender)
    return {
      accepted: false,
      reason: 'Sender is not on this stream’s allowlist; the email was refused unopened.',
    }
  const subject = String(email.subject ?? '')
  const body = String(email.body ?? '')
  const combined = `${subject}\n${body}`
  const handleMatch = combined.match(/@([A-Za-z0-9_]{1,30})/)
  const urlMatch = combined.match(/https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/[^\s"')]+/i)
  const mentioned = /mention/i.test(combined)
  const excerpt = sanitizeInboundBody(body).slice(0, 500)
  return {
    accepted: true,
    matchedSender: sender,
    item: {
      remoteId: `xemail:${sha256(`${subject}:${body.slice(0, 2000)}`)}`,
      authorHandle: handleMatch ? `@${handleMatch[1]}` : undefined,
      body: excerpt || subject,
      sourceUrl: urlMatch ? urlMatch[0] : undefined,
      remoteAt: new Date().toISOString(),
      evidenceLevel: 'unverified-candidate',
      metrics: { notificationKind: mentioned ? 'mention' : 'other' },
    },
  }
}

/* ------------------- licensed-data connector ----------------------- */

/**
 * Licensed listening-data connector — CONTRACT ONLY (charter
 * SOI-07, pre-clear §6). No vendor is selected, nothing is
 * purchased, and no code path calls a vendor: this interface is
 * the shape any future vendor must satisfy before the owner is
 * even asked — provider attribution on every observation,
 * entitlement scoping per stream, per-query costs through the
 * §9 ledger, export/storage restrictions honored at write time,
 * and revocation that actually stops the stream. A stream of
 * kind `licensed-connector` reports `unavailable` with this
 * reason until a vendor is approved by the owner's separate word.
 */
export interface LicensedListeningConnector {
  readonly vendor: string
  fetchObservations(input: {
    streamId: string
    query: ListeningQuery
    windowStart: string
    windowEnd: string
  }): Promise<{
    items: ListeningItem[]
    attribution: string
    costUsd: number
    entitlements: string[]
    storageRestrictions: string[]
  }>
  revoke(streamId: string): Promise<void>
}

export const LICENSED_CONNECTOR_UNAVAILABLE =
  'Licensed-data listening is a contract only: no vendor is selected or purchased. This stream stays unavailable until the owner approves a vendor separately.'

/* ------------------------- coverage labels ------------------------- */

export function listeningCoverageNote(input: {
  kind: ListeningKind
  network?: string | null
}): string {
  const network = input.network ?? ''
  switch (input.kind) {
    case 'owned-mentions':
      return `Owned mentions and replies already captured by the inbound runtime for this ${network || 'connected'} account. Coverage is exactly what the account’s inbound grants and transports deliver — mentions the provider never delivered are not visible here.`
    case 'keyword-search':
    case 'account-search':
      return `Documented ${network || 'provider'} search only, scoped to the saved query. Search indexes are partial by the provider’s own documentation; this is not whole-internet coverage and absence here is not proof of absence.`
    case 'rss-feed':
      return 'Public RSS/Atom feed, polled through the safe-fetch boundary with size, redirect and interval caps. Coverage is exactly what the feed publishes.'
    case 'x-notification-email':
      return 'UNVERIFIED CANDIDATE: observations come from the owner’s own X notification emails (allowlisted senders only), not from the X API. Labeled unverified-candidate until a live account proves the route. X API inbound stays off until the owner records a hard cap.'
    case 'competitor-metrics':
      return `Permitted public metrics for one named ${network || 'provider'} account, snapshotted at sync. Public numbers only — no follower identities, no audience inference.`
    case 'community-trends':
      return 'First-party aggregate over this install’s own public inbound activity. Counts only; private content never enters listening.'
    case 'licensed-connector':
      return LICENSED_CONNECTOR_UNAVAILABLE
    default:
      return 'Coverage is limited to the sources this stream names.'
  }
}

/* --------------------- channel source registry --------------------- */

export type ListeningSearchFetcher = (input: {
  account: any
  query: ListeningQuery
  credentials: Record<string, any>
  maxResults: number
}) => Promise<ListeningItem[]>

export type ListeningMetricsFetcher = (input: {
  account: any
  handle: string
  credentials: Record<string, any>
}) => Promise<Record<string, unknown>>

const searchSources = new Map<string, ListeningSearchFetcher>()
const metricsSources = new Map<string, ListeningMetricsFetcher>()

export const registerListeningSearchSource = (
  network: string,
  fetcher: ListeningSearchFetcher,
): void => {
  searchSources.set(network, fetcher)
}
export const listeningSearchSourceFor = (network: string): ListeningSearchFetcher | null =>
  searchSources.get(network) ?? null
export const registerListeningMetricsSource = (
  network: string,
  fetcher: ListeningMetricsFetcher,
): void => {
  metricsSources.set(network, fetcher)
}
export const listeningMetricsSourceFor = (network: string): ListeningMetricsFetcher | null =>
  metricsSources.get(network) ?? null

const MAX_SEARCH_RESULTS = 25

const credentialsOf = (account: any): Record<string, any> =>
  record(
    credentialsForSocialAccount(
      typeof account?.connectionReference === 'string' ? account.connectionReference : null,
    ),
  )

/** Bluesky search: documented, scoped, public API (no session needed for searchPosts). */
registerListeningSearchSource('bluesky', async ({ query }) => {
  const search = listeningQueryToSearchString(query)
  if (!search) return []
  const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(search)}&limit=${MAX_SEARCH_RESULTS}&sort=latest`
  const response = await socialFetch(url, { headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`Bluesky search failed with HTTP ${response.status}.`)
  const data: any = await response.json().catch(() => null)
  const posts = Array.isArray(data?.posts) ? data.posts : []
  return posts.map((post: any): ListeningItem => {
    const handle = typeof post?.author?.handle === 'string' ? post.author.handle : ''
    const rkey =
      String(post?.uri ?? '')
        .split('/')
        .pop() ?? ''
    return {
      remoteId: String(post?.uri ?? ''),
      authorName: post?.author?.displayName,
      authorHandle: handle ? `@${handle}` : undefined,
      authorUrl: handle ? `https://bsky.app/profile/${handle}` : undefined,
      body: sanitizeInboundBody(post?.record?.text),
      sourceUrl: handle && rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : undefined,
      remoteAt: String(post?.record?.createdAt ?? post?.indexedAt ?? new Date().toISOString()),
    }
  })
})

/** Mastodon search: documented v2 search against the account’s own instance, statuses only. */
registerListeningSearchSource('mastodon', async ({ account, query, credentials }) => {
  const instance = String(credentials.instance ?? credentials.service ?? '').replace(/\/+$/, '')
  const token = credentials.accessToken ?? credentials.token
  if (!instance || !token)
    throw new Error('Reconnect Mastodon with an instance and access token to use listening search.')
  const search = listeningQueryToSearchString(query)
  if (!search) return []
  const url = `${instance}/api/v2/search?q=${encodeURIComponent(search)}&type=statuses&limit=${MAX_SEARCH_RESULTS}`
  const response = await socialFetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`Mastodon search failed with HTTP ${response.status}.`)
  const data: any = await response.json().catch(() => null)
  const statuses = Array.isArray(data?.statuses) ? data.statuses : []
  return statuses.map((status: any): ListeningItem => {
    const acct = String(status?.account?.acct ?? '')
    return {
      remoteId: String(status?.id ?? ''),
      authorName: status?.account?.display_name,
      authorHandle: acct ? `@${acct}` : undefined,
      authorUrl: status?.account?.url,
      body: stripTags(String(status?.content ?? '')),
      sourceUrl: status?.url,
      remoteAt: String(status?.created_at ?? new Date().toISOString()),
    }
  })
})

/**
 * X search: documented recent-search, pay-per-use. The sync
 * engine reserves against the §9 ledger BEFORE this fetcher is
 * called and the stream reports `cost-blocked` when no owner cap
 * exists — this fetcher is never reached without the gate.
 */
export const X_LISTENING_USD_PER_READ = 0.005
export const X_LISTENING_PRICING_AS_OF = '2026-12-15'
registerListeningSearchSource('x', async ({ query, credentials }) => {
  const bearer = credentials.bearerToken ?? credentials.bearer ?? credentials.appBearerToken
  if (!bearer) throw new Error('Reconnect X with an app bearer token to use listening search.')
  const search = listeningQueryToSearchString(query)
  if (!search) return []
  const url =
    `https://api.x.com/2/tweets/search/recent?query=${encodeURIComponent(search)}` +
    `&max_results=${Math.max(10, MAX_SEARCH_RESULTS)}&tweet.fields=created_at,author_id` +
    `&expansions=author_id&user.fields=username,name`
  const response = await socialFetch(url, {
    headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`X search failed with HTTP ${response.status}.`)
  const data: any = await response.json().catch(() => null)
  const users = new Map<string, any>(
    (Array.isArray(data?.includes?.users) ? data.includes.users : []).map((user: any) => [
      String(user.id),
      user,
    ]),
  )
  const tweets = Array.isArray(data?.data) ? data.data : []
  return tweets.map((tweet: any): ListeningItem => {
    const user = users.get(String(tweet?.author_id ?? ''))
    const username = typeof user?.username === 'string' ? user.username : ''
    return {
      remoteId: String(tweet?.id ?? ''),
      authorName: user?.name,
      authorHandle: username ? `@${username}` : undefined,
      authorUrl: username ? `https://x.com/${username}` : undefined,
      body: sanitizeInboundBody(tweet?.text),
      sourceUrl: username && tweet?.id ? `https://x.com/${username}/status/${tweet.id}` : undefined,
      remoteAt: String(tweet?.created_at ?? new Date().toISOString()),
    }
  })
})

/** Bluesky public profile metrics (permitted public numbers only). */
registerListeningMetricsSource('bluesky', async ({ handle }) => {
  const actor = handle.replace(/^@/, '')
  const response = await socialFetch(
    `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`,
    { headers: { Accept: 'application/json' } },
  )
  if (!response.ok) throw new Error(`Bluesky profile read failed with HTTP ${response.status}.`)
  const data: any = await response.json().catch(() => null)
  if (!data?.did) throw new Error('Bluesky profile read returned no profile.')
  return {
    followersCount: data.followersCount ?? null,
    followsCount: data.followsCount ?? null,
    postsCount: data.postsCount ?? null,
    handle: data.handle ?? actor,
  }
})

/** Mastodon public account metrics via the instance lookup (permitted public numbers only). */
registerListeningMetricsSource('mastodon', async ({ account, handle, credentials }) => {
  const instance = String(
    credentials.instance ?? credentials.service ?? account?.capabilities?.instance ?? '',
  ).replace(/\/+$/, '')
  const token = credentials.accessToken ?? credentials.token
  if (!instance) throw new Error('Mastodon metrics need the account’s instance.')
  const acct = handle.replace(/^@/, '')
  const response = await socialFetch(
    `${instance}/api/v1/accounts/lookup?acct=${encodeURIComponent(acct)}`,
    {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    },
  )
  if (!response.ok) throw new Error(`Mastodon lookup failed with HTTP ${response.status}.`)
  const data: any = await response.json().catch(() => null)
  if (!data?.id) throw new Error('Mastodon lookup returned no account.')
  return {
    followersCount: data.followers_count ?? null,
    followsCount: data.following_count ?? null,
    postsCount: data.statuses_count ?? null,
    handle: data.acct ?? acct,
  }
})

/* --------------------------- spend gate ---------------------------- */

/** USD committed this calendar month for one account across the §9 ledger (waived rows excluded). */
export async function listeningMonthCommittedUsd(
  payload: Payload,
  accountId: string,
  now = new Date(),
): Promise<number> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  const rows: any = await payload.find({
    collection: 'social-api-spend',
    where: {
      and: [{ account: { equals: accountId } }, { createdAt: { greater_than_equal: monthStart } }],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  let committed = 0
  for (const row of rows.docs as any[]) {
    if (row.status === 'waived') continue
    committed += Number(row.actualUsd ?? row.estimatedUsd ?? 0)
  }
  return committed
}

async function reserveListeningSpend(
  payload: Payload,
  input: { stream: any; account: any; intentKey: string; estimatedUsd: number },
): Promise<any> {
  const existing: any = await payload.find({
    collection: 'social-api-spend',
    where: { intentKey: { equals: input.intentKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return existing.docs[0]
  try {
    return await payload.create({
      collection: 'social-api-spend',
      data: {
        site: id(input.stream.site),
        account: input.account.id,
        network: 'x',
        actionCategory: 'search',
        transport: 'direct-api',
        intentKey: input.intentKey,
        estimatedUsd: input.estimatedUsd,
        status: 'reserved',
        pricingAsOf: X_LISTENING_PRICING_AS_OF,
        note: `SOI-07 listening sync for stream ${id(input.stream)}.`,
      } as never,
      overrideAccess: true,
    })
  } catch {
    const again: any = await payload.find({
      collection: 'social-api-spend',
      where: { intentKey: { equals: input.intentKey } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    return again.docs[0]
  }
}

async function settleListeningSpend(
  payload: Payload,
  intentKey: string,
  status: 'settled' | 'waived',
  actualUsd?: number,
): Promise<void> {
  const rows: any = await payload.find({
    collection: 'social-api-spend',
    where: { intentKey: { equals: intentKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const row = rows.docs[0]
  if (!row || row.status === status) return
  await payload.update({
    collection: 'social-api-spend',
    id: row.id,
    data: { status, ...(actualUsd !== undefined ? { actualUsd } : {}) } as never,
    overrideAccess: true,
  })
}

/* --------------------------- stream CRUD --------------------------- */

const siteScopeWhere = (scope: ListeningScope): Record<string, any> | null => {
  if (scope.isGlobalOwner) return {}
  if (scope.authorizedSiteIds.length === 0) return null
  return { site: { in: scope.authorizedSiteIds } }
}

const CADENCE_FLOOR_MINUTES = 15
export const LISTENING_STORAGE_CAP_PER_STREAM = 5000

const streamCadence = (stream: any): number =>
  Math.max(CADENCE_FLOOR_MINUTES, Number(stream.cadenceMinutes ?? 60) || 60)

export async function createListeningStream(
  payload: Payload,
  scope: ListeningScope,
  input: {
    siteId: string
    label: string
    kind: ListeningKind
    accountId?: string
    network?: string
    query?: unknown
    sourceConfig?: unknown
    cadenceMinutes?: number
    alertConfig?: unknown
    monthlyCostCapUsd?: number
  },
): Promise<any> {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(input.siteId))
    throw new Error('Site is outside the operator’s authorized scope.')
  if (!LISTENING_KINDS.includes(input.kind))
    throw new Error(`Unknown listening kind: ${String(input.kind)}`)
  const query = normalizeListeningQuery(input.query ?? {})
  if (
    (input.kind === 'keyword-search' || input.kind === 'account-search') &&
    query.terms.length === 0 &&
    query.accounts.length === 0 &&
    query.hashtags.length === 0
  )
    throw new Error('A search stream needs at least one term, account or hashtag.')
  let account: any = null
  if (input.accountId) {
    account = await payload.findByID({
      collection: 'social-accounts',
      id: input.accountId,
      depth: 0,
      overrideAccess: true,
    })
    if (!account) throw new Error('Social account not found.')
    if (String(id(account.site)) !== input.siteId)
      throw new Error('The account belongs to a different site than the stream.')
  }
  if (
    ['owned-mentions', 'keyword-search', 'account-search', 'competitor-metrics'].includes(
      input.kind,
    ) &&
    !account
  )
    throw new Error(`A ${input.kind} stream needs a connected account.`)
  if (input.kind === 'rss-feed' && !String(record(input.sourceConfig).feedUrl ?? '').trim())
    throw new Error('An rss-feed stream needs sourceConfig.feedUrl.')
  if (input.kind === 'competitor-metrics') {
    const handle = String(record(input.sourceConfig).competitorHandle ?? '').trim()
    if (!handle) throw new Error('A competitor-metrics stream needs sourceConfig.competitorHandle.')
  }
  const network =
    input.network ?? (account ? String(account.network) : input.kind === 'rss-feed' ? 'rss' : '')
  // SOI-12: a stream created without its own alert cap inherits
  // the site's administrator default from the release settings
  // (absent row = the shipped default of 5, exactly what the
  // alert reader used to fall back to). An explicit cap on the
  // stream always wins and is never overwritten.
  const alertConfig = record(input.alertConfig)
  if (alertConfig.dailyCap === undefined) {
    const releaseRow = await readReleaseSettingsRow(payload, input.siteId)
    alertConfig.dailyCap = settingsFromRow(releaseRow, input.siteId).defaultAlertDailyCap
  }
  const now = new Date()
  return payload.create({
    collection: 'social-listening-streams',
    data: {
      site: input.siteId,
      label: input.label,
      account: account ? account.id : undefined,
      network,
      kind: input.kind,
      query,
      sourceConfig: record(input.sourceConfig),
      status: 'active',
      cadenceMinutes: Math.max(CADENCE_FLOOR_MINUTES, Number(input.cadenceMinutes ?? 60) || 60),
      nextSyncAt: now.toISOString(),
      lastStatus: 'never',
      coverageNote: listeningCoverageNote({ kind: input.kind, network }),
      alertConfig,
      monthlyCostCapUsd: input.monthlyCostCapUsd,
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
}

export async function getListeningStreamInScope(
  payload: Payload,
  scope: ListeningScope,
  streamId: string,
): Promise<any> {
  const stream: any = await payload.findByID({
    collection: 'social-listening-streams',
    id: streamId,
    depth: 0,
    overrideAccess: true,
  })
  if (!stream) throw new Error('Listening stream not found.')
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(String(id(stream.site))))
    throw new Error('Listening stream is outside the operator’s authorized scope.')
  return stream
}

export async function updateListeningStream(
  payload: Payload,
  scope: ListeningScope,
  streamId: string,
  patch: {
    label?: string
    status?: 'active' | 'paused' | 'silenced' | 'disabled'
    query?: unknown
    sourceConfig?: unknown
    cadenceMinutes?: number
    alertConfig?: unknown
    monthlyCostCapUsd?: number | null
  },
): Promise<any> {
  const stream = await getListeningStreamInScope(payload, scope, streamId)
  const data: Record<string, any> = {}
  if (patch.label !== undefined) data.label = patch.label
  if (patch.status !== undefined) data.status = patch.status
  if (patch.query !== undefined) data.query = normalizeListeningQuery(patch.query)
  if (patch.sourceConfig !== undefined) data.sourceConfig = record(patch.sourceConfig)
  if (patch.cadenceMinutes !== undefined)
    data.cadenceMinutes = Math.max(CADENCE_FLOOR_MINUTES, Number(patch.cadenceMinutes) || 60)
  if (patch.alertConfig !== undefined) data.alertConfig = record(patch.alertConfig)
  if (patch.monthlyCostCapUsd !== undefined) data.monthlyCostCapUsd = patch.monthlyCostCapUsd
  if (data.status === 'active' && stream.status !== 'active')
    data.nextSyncAt = new Date().toISOString()
  return payload.update({
    collection: 'social-listening-streams',
    id: stream.id,
    data: data as never,
    overrideAccess: true,
  })
}

export async function listListeningStreams(
  payload: Payload,
  scope: ListeningScope,
  input: { siteId?: string } = {},
): Promise<any[]> {
  const scopeWhere = siteScopeWhere(scope)
  if (scopeWhere === null) return []
  const where: Record<string, any> = { ...scopeWhere }
  if (input.siteId) {
    if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(input.siteId)) return []
    where.site = { equals: input.siteId }
  }
  const rows: any = await payload.find({
    collection: 'social-listening-streams',
    where,
    limit: 200,
    depth: 0,
    overrideAccess: true,
    sort: 'label',
  })
  return rows.docs
}

export async function listListeningObservations(
  payload: Payload,
  scope: ListeningScope,
  input: { streamId?: string; limit?: number } = {},
): Promise<any[]> {
  const scopeWhere = siteScopeWhere(scope)
  if (scopeWhere === null) return []
  const where: Record<string, any> = { ...scopeWhere }
  if (input.streamId) {
    await getListeningStreamInScope(payload, scope, input.streamId)
    where.stream = { equals: input.streamId }
  }
  const rows: any = await payload.find({
    collection: 'social-listening-observations',
    where,
    limit: Math.min(200, Math.max(1, input.limit ?? 50)),
    depth: 0,
    overrideAccess: true,
    sort: '-remoteAt',
  })
  return rows.docs
}

export async function listListeningAlerts(
  payload: Payload,
  scope: ListeningScope,
  input: { streamId?: string; limit?: number } = {},
): Promise<any[]> {
  const scopeWhere = siteScopeWhere(scope)
  if (scopeWhere === null) return []
  const where: Record<string, any> = { ...scopeWhere }
  if (input.streamId) {
    await getListeningStreamInScope(payload, scope, input.streamId)
    where.stream = { equals: input.streamId }
  }
  const rows: any = await payload.find({
    collection: 'social-listening-alerts',
    where,
    limit: Math.min(100, Math.max(1, input.limit ?? 25)),
    depth: 0,
    overrideAccess: true,
    sort: '-createdAt',
  })
  return rows.docs
}

/* ------------------------------ alerts ----------------------------- */

const alertConfigOf = (stream: any) => {
  const config = record(stream.alertConfig)
  return {
    dailyCap: Math.max(0, Number(config.dailyCap ?? 5) || 0),
    anomalyEnabled: config.anomalyEnabled !== false,
    anomalyMinBaselineDays: Math.max(1, Number(config.anomalyMinBaselineDays ?? 7) || 7),
    anomalyMultiplier: Math.max(1.5, Number(config.anomalyMultiplier ?? 3) || 3),
  }
}

/**
 * Durable alert discipline (A25): one row per stream + kind +
 * window (the dedupeKey), silence and caps as visible states. An
 * alert at the cap is `suppressed`, on a silenced stream
 * `silenced` — never silently dropped, never delivered twice.
 */
export async function recordListeningAlert(
  payload: Payload,
  input: {
    stream: any
    kind: 'volume-anomaly' | 'stream-unavailable' | 'cost-cap' | 'digest'
    title: string
    detail?: Record<string, unknown>
    observationCount?: number
    windowStart?: string
    windowEnd?: string
    dedupeKey: string
    now?: Date
  },
): Promise<{ alert: any; created: boolean }> {
  const now = input.now ?? new Date()
  const existing: any = await payload.find({
    collection: 'social-listening-alerts',
    where: { dedupeKey: { equals: input.dedupeKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return { alert: existing.docs[0], created: false }
  let state: 'delivered' | 'suppressed' | 'silenced' = 'delivered'
  if (input.stream.status === 'silenced') state = 'silenced'
  else if (input.kind !== 'digest') {
    const config = alertConfigOf(input.stream)
    const startOfDay = new Date(now)
    startOfDay.setUTCHours(0, 0, 0, 0)
    const deliveredToday: any = await payload.count({
      collection: 'social-listening-alerts',
      where: {
        and: [
          { stream: { equals: id(input.stream) } },
          { state: { equals: 'delivered' } },
          { createdAt: { greater_than_equal: startOfDay.toISOString() } },
        ],
      },
      overrideAccess: true,
    })
    if (deliveredToday.totalDocs >= config.dailyCap) state = 'suppressed'
  }
  try {
    const alert = await payload.create({
      collection: 'social-listening-alerts',
      data: {
        site: id(input.stream.site),
        stream: input.stream.id,
        kind: input.kind,
        title: input.title,
        detail: input.detail ?? {},
        state,
        observationCount: input.observationCount ?? 0,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        deliveredAt: state === 'delivered' ? now.toISOString() : undefined,
        dedupeKey: input.dedupeKey,
        retentionCategory: 'operational',
      } as never,
      overrideAccess: true,
    })
    return { alert, created: true }
  } catch {
    const again: any = await payload.find({
      collection: 'social-listening-alerts',
      where: { dedupeKey: { equals: input.dedupeKey } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    return { alert: again.docs[0], created: false }
  }
}

/* --------------------------- sync engine --------------------------- */

type ChannelOutcome = {
  status: ListeningSyncStatus
  items: ListeningItem[]
  note?: string
}

const accountFor = async (payload: Payload, stream: any): Promise<any | null> => {
  if (!stream.account) return null
  return payload.findByID({
    collection: 'social-accounts',
    id: id(stream.account),
    depth: 0,
    overrideAccess: true,
  })
}

/** Capability gate for account-scoped channels: the SOI-02 snapshot decides, and its reason is the label. */
function capabilityBlock(
  account: any,
  action: 'read' | 'search' | 'readMetrics',
): { blocked: true; reason: string } | { blocked: false } {
  const snapshot = computeInboundCapabilitySnapshot(account)
  const cell = snapshot.actions[action]
  if (cell.effective) return { blocked: false }
  return {
    blocked: true,
    reason:
      cell.safeFailureReason ?? 'The account has no effective inbound capability for this channel.',
  }
}

async function ownedMentionsChannel(
  payload: Payload,
  stream: any,
  account: any,
  now: Date,
): Promise<ChannelOutcome> {
  const block = capabilityBlock(account, 'read')
  if (block.blocked) return { status: 'unavailable', items: [], note: block.reason }
  const since = stream.lastSyncAt
    ? new Date(Date.parse(stream.lastSyncAt) - 5 * 60 * 1000).toISOString()
    : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const conversations: any = await payload.find({
    collection: 'social-conversations',
    where: {
      and: [
        { account: { equals: account.id } },
        { channelType: { equals: 'mention' } },
        { lastInboundAt: { greater_than_equal: since } },
      ],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  const items: ListeningItem[] = []
  for (const conversation of conversations.docs as any[]) {
    const rows: any = await payload.find({
      collection: 'social-interaction-items',
      where: {
        and: [
          { conversation: { equals: conversation.id } },
          { direction: { equals: 'inbound' } },
          // Private content never enters listening (CONTRACTS §4).
          { visibility: { equals: 'public' } },
        ],
      },
      limit: 50,
      depth: 1,
      overrideAccess: true,
      sort: '-remoteAt',
    })
    for (const row of rows.docs as any[]) {
      const participant = record(row.participant)
      items.push({
        remoteId: String(row.remoteId ?? ''),
        authorName: participant.displayName,
        authorHandle: participant.handle,
        authorUrl: participant.profileUrl,
        body: row.body,
        sourceUrl: conversation.remoteUrl ?? undefined,
        remoteAt: String(row.remoteAt ?? now.toISOString()),
        replyable: true,
        inboxItemId: String(row.id),
      })
    }
  }
  return { status: items.length > 0 ? 'ok' : 'no-results', items }
}

async function searchChannel(
  payload: Payload,
  stream: any,
  account: any,
  now: Date,
): Promise<ChannelOutcome> {
  const network = String(account.network)
  const fetcher = listeningSearchSourceFor(network)
  if (!fetcher)
    return {
      status: 'unavailable',
      items: [],
      note: `No documented listening search surface is registered for ${network}; the channel stays unavailable rather than scraping.`,
    }
  const query = normalizeListeningQuery(stream.query ?? {})

  // Metered networks (X): the §9 ledger + hard cap gate runs
  // BEFORE any provider call — and before the capability gate,
  // because the SOI-02 snapshot ALSO policy-blocks X search
  // when no cap is recorded; running the cost gate first keeps
  // `cost-blocked` the distinct, actionable state A26 names
  // instead of folding it into `unavailable`. No cap recorded
  // → cost-blocked, nothing fetched, nothing spent.
  let intentKey: string | null = null
  if (network === 'x') {
    const budget = record(account.transportBudget)
    const accountCap =
      typeof budget.monthlyCapUsd === 'number' && budget.monthlyCapUsd > 0
        ? budget.monthlyCapUsd
        : null
    const streamCap =
      typeof stream.monthlyCostCapUsd === 'number' && stream.monthlyCostCapUsd > 0
        ? stream.monthlyCostCapUsd
        : null
    const cap = Math.min(accountCap ?? Infinity, streamCap ?? Infinity)
    if (!Number.isFinite(cap))
      return {
        status: 'cost-blocked',
        items: [],
        note: 'X listening is pay-per-use and stays off until the owner records a hard monthly cap on the account (or this stream). Nothing was fetched or spent.',
      }
    const committed = await listeningMonthCommittedUsd(payload, String(account.id), now)
    const estimated = MAX_SEARCH_RESULTS * X_LISTENING_USD_PER_READ
    if (committed + estimated > cap) {
      await recordListeningAlert(payload, {
        stream,
        kind: 'cost-cap',
        title: `Listening paused at the cost cap for ${stream.label}`,
        detail: { committedUsd: committed, capUsd: cap, estimatedUsd: estimated },
        dedupeKey: `cost-cap:${id(stream)}:${dayKey(now)}`,
        now,
      })
      return {
        status: 'cost-blocked',
        items: [],
        note: `The recorded cap ($${cap.toFixed(2)}) would be exceeded by this sync (committed $${committed.toFixed(2)} + estimated $${estimated.toFixed(2)}). Nothing was fetched or spent.`,
      }
    }
    intentKey = `listening:${id(stream)}:${now.getTime()}`
  }
  const block = capabilityBlock(account, 'search')
  if (block.blocked) {
    return { status: 'unavailable', items: [], note: block.reason }
  }
  if (intentKey)
    await reserveListeningSpend(payload, {
      stream,
      account,
      intentKey,
      estimatedUsd: MAX_SEARCH_RESULTS * X_LISTENING_USD_PER_READ,
    })

  try {
    const items = await fetcher({
      account,
      query,
      credentials: credentialsOf(account),
      maxResults: MAX_SEARCH_RESULTS,
    })
    if (intentKey)
      await settleListeningSpend(
        payload,
        intentKey,
        'settled',
        items.length * X_LISTENING_USD_PER_READ,
      )
    return { status: items.length > 0 ? 'ok' : 'no-results', items }
  } catch (error) {
    if (intentKey) await settleListeningSpend(payload, intentKey, 'waived')
    throw error
  }
}

/** Feed body loader: safeFetch with the charter caps in production; injectable for tests. */
export type ListeningFeedFetch = (feedUrl: string) => Promise<string>

const defaultFeedFetch: ListeningFeedFetch = async (feedUrl) => {
  const response = await safeFetch(
    feedUrl,
    { headers: { Accept: 'application/rss+xml, application/atom+xml, text/xml' } },
    { maxBytes: 512 * 1024, maxRedirects: 3 },
  )
  if (!response.ok) throw new Error(`Feed fetch failed with HTTP ${response.status}.`)
  return response.text()
}

async function rssChannel(
  stream: any,
  feedFetch: ListeningFeedFetch = defaultFeedFetch,
): Promise<ChannelOutcome> {
  const feedUrl = String(record(stream.sourceConfig).feedUrl ?? '').trim()
  if (!feedUrl) return { status: 'unavailable', items: [], note: 'The stream has no feedUrl.' }
  const xml = await feedFetch(feedUrl)
  const feedItems = parseListeningFeed(xml)
  return {
    status: feedItems.length > 0 ? 'ok' : 'no-results',
    items: feedItems.map((item) => ({
      remoteId: item.remoteId,
      authorName: item.author,
      body: [item.title, item.summary].filter(Boolean).join(' — '),
      sourceUrl: item.link || undefined,
      remoteAt: item.publishedAt,
    })),
  }
}

async function competitorMetricsChannel(stream: any, account: any): Promise<ChannelOutcome> {
  const network = String(account.network)
  const fetcher = listeningMetricsSourceFor(network)
  if (!fetcher)
    return {
      status: 'unavailable',
      items: [],
      note: `No permitted public-metrics read is registered for ${network}.`,
    }
  const block = capabilityBlock(account, 'readMetrics')
  if (block.blocked) return { status: 'unavailable', items: [], note: block.reason }
  const handle = String(record(stream.sourceConfig).competitorHandle ?? '').trim()
  const metrics = await fetcher({ account, handle, credentials: credentialsOf(account) })
  return {
    status: 'ok',
    items: [
      {
        remoteId: `metrics:${network}:${handle.toLowerCase()}:${new Date().toISOString().slice(0, 10)}`,
        authorHandle: handle.startsWith('@') ? handle : `@${handle}`,
        metrics,
        remoteAt: new Date().toISOString(),
      },
    ],
  }
}

async function communityTrendsChannel(
  payload: Payload,
  stream: any,
  now: Date,
): Promise<ChannelOutcome> {
  const siteId = id(stream.site)
  const accounts: any = await payload.find({
    collection: 'social-accounts',
    where: { site: { equals: siteId } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  const accountIds = (accounts.docs as any[]).map((account) => String(account.id))
  if (accountIds.length === 0)
    return { status: 'no-results', items: [], note: 'The site has no connected accounts yet.' }
  const dayStart = new Date(now)
  dayStart.setUTCHours(0, 0, 0, 0)
  const conversations: any = await payload.find({
    collection: 'social-conversations',
    where: {
      and: [
        { account: { in: accountIds } },
        { lastInboundAt: { greater_than_equal: dayStart.toISOString() } },
      ],
    },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  let publicItems = 0
  let mentions = 0
  for (const conversation of conversations.docs as any[]) {
    const count: any = await payload.count({
      collection: 'social-interaction-items',
      where: {
        and: [
          { conversation: { equals: conversation.id } },
          { direction: { equals: 'inbound' } },
          { visibility: { equals: 'public' } },
          { remoteAt: { greater_than_equal: dayStart.toISOString() } },
        ],
      },
      overrideAccess: true,
    })
    publicItems += count.totalDocs
    if (conversation.channelType === 'mention') mentions += count.totalDocs
  }
  return {
    status: 'ok',
    items: [
      {
        remoteId: `trends:${siteId}:${dayKey(now)}`,
        metrics: {
          publicItemsToday: publicItems,
          mentionsToday: mentions,
          accounts: accountIds.length,
        },
        remoteAt: now.toISOString(),
      },
    ],
  }
}

async function writeObservations(
  payload: Payload,
  stream: any,
  items: ListeningItem[],
): Promise<{ created: number; duplicates: number }> {
  let created = 0
  let duplicates = 0
  for (const item of items) {
    const dedupeKey = listeningDedupeKey({
      network: stream.network,
      remoteId: item.remoteId,
      sourceUrl: item.sourceUrl,
    })
    const existing: any = await payload.find({
      collection: 'social-listening-observations',
      where: {
        and: [{ stream: { equals: id(stream) } }, { dedupeKey: { equals: dedupeKey } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (existing.docs[0]) {
      duplicates += 1
      continue
    }
    const sentiment = scoreListeningSentiment(item.body)
    try {
      await payload.create({
        collection: 'social-listening-observations',
        data: {
          site: id(stream.site),
          stream: id(stream),
          account: stream.account ? id(stream.account) : undefined,
          dedupeKey,
          clusterKey: listeningClusterKey({
            network: stream.network,
            remoteId: item.remoteId,
            sourceUrl: item.sourceUrl,
          }),
          network: stream.network,
          sourceKind: String(stream.kind),
          remoteId: item.remoteId,
          authorName: item.authorName,
          authorHandle: item.authorHandle,
          authorUrl: item.authorUrl,
          body: item.body ? sanitizeInboundBody(item.body).slice(0, 2000) : undefined,
          sourceUrl: item.sourceUrl,
          remoteAt: item.remoteAt,
          sentimentLabel: sentiment.label,
          sentimentConfidence: sentiment.confidence ?? undefined,
          metrics: item.metrics ?? {},
          evidenceLevel: item.evidenceLevel ?? 'provider-verified',
          replyable: Boolean(item.replyable && item.inboxItemId),
          inboxItem: item.inboxItemId,
          retentionCategory: 'interaction',
        } as never,
        overrideAccess: true,
      })
      created += 1
    } catch {
      duplicates += 1
    }
  }
  return { created, duplicates }
}

/** Storage cap (A26): prune the stream’s oldest observations beyond the cap. */
async function pruneListeningObservations(payload: Payload, stream: any): Promise<number> {
  const total: any = await payload.count({
    collection: 'social-listening-observations',
    where: { stream: { equals: id(stream) } },
    overrideAccess: true,
  })
  const excess = total.totalDocs - LISTENING_STORAGE_CAP_PER_STREAM
  if (excess <= 0) return 0
  const oldest: any = await payload.find({
    collection: 'social-listening-observations',
    where: { stream: { equals: id(stream) } },
    limit: excess,
    depth: 0,
    overrideAccess: true,
    sort: 'remoteAt',
  })
  let pruned = 0
  for (const row of oldest.docs as any[]) {
    await payload.delete({
      collection: 'social-listening-observations',
      id: row.id,
      overrideAccess: true,
    })
    pruned += 1
  }
  return pruned
}

async function dailyObservationCounts(
  payload: Payload,
  stream: any,
  days: number,
  now: Date,
): Promise<{ counts: number[]; today: number }> {
  const counts: number[] = []
  let today = 0
  for (let offset = days; offset >= 0; offset -= 1) {
    const start = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000)
    start.setUTCHours(0, 0, 0, 0)
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000)
    const count: any = await payload.count({
      collection: 'social-listening-observations',
      where: {
        and: [
          { stream: { equals: id(stream) } },
          { createdAt: { greater_than_equal: start.toISOString() } },
          { createdAt: { less_than: end.toISOString() } },
        ],
      },
      overrideAccess: true,
    })
    if (offset === 0) today = count.totalDocs
    else counts.push(count.totalDocs)
  }
  return { counts, today }
}

export type ListeningSyncResult = {
  streamId: string
  status: ListeningSyncStatus
  fetched: number
  created: number
  duplicates: number
  pruned: number
  note?: string
}

/**
 * One stream sync. The outcome is always recorded on the stream
 * (lastSyncAt, lastStatus, lastError, coverage note, nextSyncAt)
 * — a failed or blocked sync is a visible state, never a silent
 * skip, and `no-results` is recorded distinctly from
 * `unavailable` (A23).
 */
export async function syncListeningStream(
  payload: Payload,
  streamId: string,
  opts: { now?: Date; feedFetch?: ListeningFeedFetch } = {},
): Promise<ListeningSyncResult> {
  const now = opts.now ?? new Date()
  const stream: any = await payload.findByID({
    collection: 'social-listening-streams',
    id: streamId,
    depth: 0,
    overrideAccess: true,
  })
  if (!stream) throw new Error('Listening stream not found.')
  const finish = async (
    status: ListeningSyncStatus,
    outcome: Partial<ListeningSyncResult> & { note?: string; error?: unknown },
  ): Promise<ListeningSyncResult> => {
    await payload.update({
      collection: 'social-listening-streams',
      id: stream.id,
      data: {
        lastSyncAt: now.toISOString(),
        lastStatus: status,
        lastError:
          outcome.error !== undefined
            ? {
                kind: status,
                message:
                  outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
                note: outcome.note,
                at: now.toISOString(),
              }
            : outcome.note
              ? { kind: status, message: outcome.note, at: now.toISOString() }
              : null,
        coverageNote: listeningCoverageNote({
          kind: stream.kind,
          network: stream.network,
        }),
        nextSyncAt: new Date(now.getTime() + streamCadence(stream) * 60 * 1000).toISOString(),
      } as never,
      overrideAccess: true,
    })
    if (status === 'unavailable' || status === 'error') {
      await recordListeningAlert(payload, {
        stream,
        kind: 'stream-unavailable',
        title:
          status === 'error'
            ? `Listening sync failed for ${stream.label}`
            : `Listening source unavailable for ${stream.label}`,
        detail: { status, note: outcome.note },
        dedupeKey: `unavailable:${id(stream)}:${dayKey(now)}`,
        now,
      })
    }
    return {
      streamId: String(stream.id),
      status,
      fetched: outcome.fetched ?? 0,
      created: outcome.created ?? 0,
      duplicates: outcome.duplicates ?? 0,
      pruned: outcome.pruned ?? 0,
      note: outcome.note,
    }
  }

  if (stream.status === 'paused' || stream.status === 'disabled')
    return {
      streamId: String(stream.id),
      status: 'unavailable',
      fetched: 0,
      created: 0,
      duplicates: 0,
      pruned: 0,
      note: `Stream is ${stream.status}; sync skipped without touching its recorded state.`,
    }

  try {
    let outcome: ChannelOutcome
    const account = await accountFor(payload, stream)
    switch (String(stream.kind) as ListeningKind) {
      case 'owned-mentions':
        if (!account) return finish('unavailable', { note: 'The stream has no account.' })
        outcome = await ownedMentionsChannel(payload, stream, account, now)
        break
      case 'keyword-search':
      case 'account-search':
        if (!account) return finish('unavailable', { note: 'The stream has no account.' })
        outcome = await searchChannel(payload, stream, account, now)
        break
      case 'rss-feed':
        outcome = await rssChannel(stream, opts.feedFetch)
        break
      case 'x-notification-email':
        outcome = {
          status: 'unavailable',
          items: [],
          note: 'No mailbox is wired to this install yet. Observations arrive through operator ingestion of the owner’s own notification emails; the stream syncs nothing on its own and claims nothing.',
        }
        break
      case 'competitor-metrics':
        if (!account) return finish('unavailable', { note: 'The stream has no account.' })
        outcome = await competitorMetricsChannel(stream, account)
        break
      case 'community-trends':
        outcome = await communityTrendsChannel(payload, stream, now)
        break
      case 'licensed-connector':
        outcome = { status: 'unavailable', items: [], note: LICENSED_CONNECTOR_UNAVAILABLE }
        break
      default:
        outcome = {
          status: 'unavailable',
          items: [],
          note: `Unknown listening kind: ${String(stream.kind)}`,
        }
    }
    if (outcome.status !== 'ok' && outcome.status !== 'no-results')
      return finish(outcome.status, { note: outcome.note, fetched: outcome.items.length })

    const { created, duplicates } = await writeObservations(payload, stream, outcome.items)
    const pruned = await pruneListeningObservations(payload, stream)

    // Volume anomaly (A25): sufficient history or silence.
    const config = alertConfigOf(stream)
    if (config.anomalyEnabled && created > 0) {
      const { counts, today } = await dailyObservationCounts(
        payload,
        stream,
        config.anomalyMinBaselineDays + 7,
        now,
      )
      const anomaly = detectListeningVolumeAnomaly(counts, today, {
        minBaselineDays: config.anomalyMinBaselineDays,
        multiplier: config.anomalyMultiplier,
      })
      if (anomaly.anomaly) {
        await recordListeningAlert(payload, {
          stream,
          kind: 'volume-anomaly',
          title: `Listening volume spike on ${stream.label}`,
          detail: {
            todayCount: today,
            baselineMean: anomaly.baselineMean,
            threshold: anomaly.threshold,
            baselineDays: anomaly.baselineDays,
          },
          observationCount: today,
          dedupeKey: `anomaly:${id(stream)}:${dayKey(now)}`,
          now,
        })
      }
    }
    return finish(outcome.status, {
      fetched: outcome.items.length,
      created,
      duplicates,
      pruned,
      note: outcome.note,
    })
  } catch (error) {
    return finish('error', { error })
  }
}

/** Fair sweep: due active streams, most-overdue first, each queued as its own sync job. */
export async function sweepDueListeningStreams(
  payload: Payload,
  input: { now?: Date; limit?: number } = {},
): Promise<{ queued: number }> {
  const now = input.now ?? new Date()
  const due: any = await payload.find({
    collection: 'social-listening-streams',
    where: { status: { equals: 'active' } },
    limit: 200,
    depth: 0,
    overrideAccess: true,
    sort: 'nextSyncAt',
  })
  const limit = input.limit ?? 20
  let queued = 0
  for (const stream of due.docs as any[]) {
    if (queued >= limit) break
    if (stream.nextSyncAt && Date.parse(stream.nextSyncAt) > now.getTime()) continue
    await queueJobGuarded(payload, {
      task: 'social-listening-sync',
      queue: 'operations',
      input: { streamId: String(stream.id) },
    })
    queued += 1
  }
  return { queued }
}

/* ------------------------- X email ingestion ----------------------- */

/**
 * Operator ingestion of one X notification email into its stream.
 * The allowlist decides; the parser labels; the observation is
 * `unverified-candidate` forever until live proof upgrades the
 * route’s standing — individual rows are never relabeled.
 */
export async function ingestXNotificationEmail(
  payload: Payload,
  scope: ListeningScope,
  streamId: string,
  email: XNotificationEmail,
): Promise<{ accepted: boolean; reason?: string; created?: number }> {
  const stream = await getListeningStreamInScope(payload, scope, streamId)
  if (stream.kind !== 'x-notification-email')
    throw new Error('This stream is not an x-notification-email stream.')
  const allowlist = (record(stream.sourceConfig).senderAllowlist as unknown[] | undefined) ?? []
  const parsed = parseXNotificationEmail(email, allowlist.map(String))
  if (!parsed.accepted) return { accepted: false, reason: parsed.reason }
  const { created } = await writeObservations(payload, stream, [parsed.item])
  await payload.update({
    collection: 'social-listening-streams',
    id: stream.id,
    data: { lastSyncAt: new Date().toISOString(), lastStatus: 'ok', lastError: null } as never,
    overrideAccess: true,
  })
  return { accepted: true, created }
}

/* ---------------------------- promotion ---------------------------- */

/**
 * Promotion is a LINK, never a send: an observation joins the
 * inbox only by pointing at the interaction item that already
 * lives there through an authorized channel. Anything else is
 * refused in plain words — listening can never manufacture a
 * replyable thread, a DM, or any outbound action (pre-clear §2).
 */
export async function promoteListeningObservation(
  payload: Payload,
  scope: ListeningScope,
  observationId: string,
): Promise<{ conversationId: string; itemId: string }> {
  const observation: any = await payload.findByID({
    collection: 'social-listening-observations',
    id: observationId,
    depth: 0,
    overrideAccess: true,
  })
  if (!observation) throw new Error('Listening observation not found.')
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(String(id(observation.site))))
    throw new Error('Listening observation is outside the operator’s authorized scope.')
  if (!observation.replyable || !observation.inboxItem)
    throw new Error(
      'This observation is not replyable through an authorized channel, so it stays an observation. Listening never creates a conversation or a DM.',
    )
  const item: any = await payload.findByID({
    collection: 'social-interaction-items',
    id: id(observation.inboxItem),
    depth: 0,
    overrideAccess: true,
  })
  if (!item) throw new Error('The linked inbox item no longer exists.')
  return { conversationId: String(id(item.conversation)), itemId: String(item.id) }
}

/* ------------------------------ digest ----------------------------- */

const isoWeekKey = (date: Date): string => {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = (thursday.getUTCDay() + 6) % 7
  thursday.setUTCDate(thursday.getUTCDate() - day + 3)
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4))
  const firstDay = (firstThursday.getUTCDay() + 6) % 7
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3)
  const week =
    1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000))
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export type ListeningDigestSummary = {
  streamId: string
  label: string
  week: string
  newObservations: number
  sentiment: Record<string, number>
  alertsDelivered: number
  lastStatus: string
}

/**
 * Weekly digest (charter SOI-07): one durable digest row per
 * stream per ISO week, composed from the week’s observations and
 * alerts. Repeated ticks converge on the dedupeKey — a digest is
 * never delivered twice for the same week.
 */
export async function runListeningWeeklyDigest(
  payload: Payload,
  input: { now?: Date; siteId?: string } = {},
): Promise<ListeningDigestSummary[]> {
  const now = input.now ?? new Date()
  const week = isoWeekKey(now)
  const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  const streams: any = await payload.find({
    collection: 'social-listening-streams',
    where: {
      and: [
        { status: { in: ['active', 'paused', 'silenced'] } },
        ...(input.siteId ? [{ site: { equals: input.siteId } }] : []),
      ],
    },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  const summaries: ListeningDigestSummary[] = []
  for (const stream of streams.docs as any[]) {
    const observations: any = await payload.find({
      collection: 'social-listening-observations',
      where: {
        and: [
          { stream: { equals: stream.id } },
          { createdAt: { greater_than_equal: weekStart.toISOString() } },
        ],
      },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const sentiment: Record<string, number> = {}
    for (const observation of observations.docs as any[])
      sentiment[String(observation.sentimentLabel ?? 'unknown')] =
        (sentiment[String(observation.sentimentLabel ?? 'unknown')] ?? 0) + 1
    const alerts: any = await payload.count({
      collection: 'social-listening-alerts',
      where: {
        and: [
          { stream: { equals: stream.id } },
          { state: { equals: 'delivered' } },
          { createdAt: { greater_than_equal: weekStart.toISOString() } },
        ],
      },
      overrideAccess: true,
    })
    const summary: ListeningDigestSummary = {
      streamId: String(stream.id),
      label: String(stream.label),
      week,
      newObservations: observations.docs.length,
      sentiment,
      alertsDelivered: alerts.totalDocs,
      lastStatus: String(stream.lastStatus ?? 'never'),
    }
    await recordListeningAlert(payload, {
      stream,
      kind: 'digest',
      title: `Weekly listening digest — ${stream.label} (${week})`,
      detail: { ...summary },
      observationCount: summary.newObservations,
      windowStart: weekStart.toISOString(),
      windowEnd: now.toISOString(),
      dedupeKey: `digest:${id(stream)}:${week}`,
      now,
    })
    summaries.push(summary)
  }
  return summaries
}

/* ----------------------------- coverage ---------------------------- */

export type ListeningCoverageRow = {
  streamId: string
  label: string
  kind: string
  network: string
  status: string
  lastSyncAt: string | null
  lastStatus: string
  coverageNote: string
  lastError: unknown
}

/**
 * The data coverage dashboard (A23): every stream with its
 * source, last sync, retrieval status and honest coverage note.
 * `no-results` and `unavailable` stay distinct rows in the data,
 * not just the labels.
 */
export async function getListeningCoverage(
  payload: Payload,
  scope: ListeningScope,
  input: { siteId?: string } = {},
): Promise<ListeningCoverageRow[]> {
  const streams = await listListeningStreams(payload, scope, input)
  return streams.map((stream: any) => ({
    streamId: String(stream.id),
    label: String(stream.label),
    kind: String(stream.kind),
    network: String(stream.network ?? ''),
    status: String(stream.status),
    lastSyncAt: stream.lastSyncAt ?? null,
    lastStatus: String(stream.lastStatus ?? 'never'),
    coverageNote: String(stream.coverageNote ?? ''),
    lastError: stream.lastError ?? null,
  }))
}
