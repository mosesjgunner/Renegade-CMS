/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-07 — social listening: real-Payload acceptance on a
 * migrations-built PostgreSQL database (gates A23–A26).
 *
 * Proves, entirely in harness (provider fetchers are registered
 * fakes in this process; the RSS channel runs through its
 * safeFetch seam):
 *   - stream creation validates the bounded query and channel
 *     requirements, and stamps an honest coverage note (A23);
 *   - owned mentions ride the SOI-02 projection: public items
 *     become replyable observations linked to their inbox item,
 *     private items never enter listening, and a re-sync
 *     converges with zero duplicates (A24);
 *   - the same item seen by two streams shares one cluster key,
 *     so cross-stream volume never inflates (A24);
 *   - `no-results` and `unavailable` are distinct recorded
 *     outcomes (A23);
 *   - X listening is cost-blocked with no cap recorded — nothing
 *     fetched, nothing spent — and with a cap it reserves and
 *     settles through the §9 ledger (A26);
 *   - alert caps suppress durably, silence is a state, digests
 *     converge per ISO week (A25);
 *   - the X notification-email candidate ingests only from the
 *     allowlist and labels rows unverified-candidate;
 *   - competitor metrics snapshot public numbers only;
 *   - promotion links an already-replyable mention and refuses
 *     everything else in plain words.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  createListeningStream,
  ingestXNotificationEmail,
  listListeningObservations,
  promoteListeningObservation,
  recordListeningAlert,
  registerListeningMetricsSource,
  registerListeningSearchSource,
  runListeningWeeklyDigest,
  syncListeningStream,
  updateListeningStream,
  type ListeningItem,
  type ListeningScope,
} from '../../src/modules/social/listening'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let scope: ListeningScope
let blueskyAccount: any
let xNoCapAccount: any
let xCappedAccount: any
let threadsAccount: any
let mentionConversationId = ''
let mentionItemId = ''

const RSS_XML = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Example</title>
<item><title>Renegade roundup</title><link>https://blog.example/roundup</link>
<guid>rss-${nonce}-1</guid><pubDate>Mon, 22 Dec 2026 10:00:00 GMT</pubDate>
<description>All the news</description></item>
</channel></rss>`

const searchItems: ListeningItem[] = [
  {
    remoteId: `at://did:plc:fan/app.bsky.feed.post/${nonce}1`,
    authorHandle: '@fan',
    authorName: 'Fan',
    body: 'I love the new renegade episode, great stuff',
    sourceUrl: `https://bsky.app/profile/fan/post/${nonce}1?utm_source=feed`,
    remoteAt: new Date().toISOString(),
  },
  {
    remoteId: `at://did:plc:fan/app.bsky.feed.post/${nonce}2`,
    authorHandle: '@fan',
    body: 'renegade mentioned again',
    sourceUrl: `https://bsky.app/profile/fan/post/${nonce}2`,
    remoteAt: new Date().toISOString(),
  },
]

const makeAccount = async (label: string, extra: Record<string, unknown> = {}) =>
  payload.create({
    collection: 'social-accounts' as never,
    data: {
      site: siteId,
      displayName: `SOI-07 ${label} ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: `${label.toLowerCase()}-${nonce}`,
      capabilityState: 'available',
      capabilities: { inboundGrants: { read: true, search: true, readMetrics: true } },
      credentialHealth: 'healthy',
      ...extra,
    } as never,
    overrideAccess: true,
  }) as Promise<any>

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })

  // Registered fakes replace the production fetchers in this
  // process only: deterministic, offline, and honest about it.
  registerListeningSearchSource('bluesky', async () => searchItems)
  registerListeningSearchSource('x', async () =>
    searchItems.slice(0, 3).map((item, index) => ({
      ...item,
      remoteId: `x-${nonce}-${index}`,
      sourceUrl: `https://x.com/fan/status/${nonce}${index}`,
    })),
  )
  registerListeningMetricsSource('bluesky', async () => ({
    followersCount: 4242,
    followsCount: 12,
    postsCount: 99,
  }))

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-07 ${nonce}`,
      slug: `soi07-${nonce}`,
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
      email: `soi07-operator-${nonce}@example.test`,
      password: 'soi07-' + 'test-password',
      name: 'SOI-07 Operator',
    } as never,
    overrideAccess: true,
  })
  scope = { actorId: String(user.id), isGlobalOwner: true, authorizedSiteIds: [] }

  blueskyAccount = await makeAccount('Bluesky')
  xNoCapAccount = await makeAccount('XNoCap', {
    network: 'x',
    capabilities: { inboundGrants: { search: true } },
    transportBudget: {},
  })
  xCappedAccount = await makeAccount('XCapped', {
    network: 'x',
    capabilities: { inboundGrants: { search: true } },
    transportBudget: { monthlyCapUsd: 5 },
  })
  threadsAccount = await makeAccount('Threads', { network: 'threads' })

  // One public mention + one private item, projected shape.
  const participant: any = await payload.create({
    collection: 'social-external-participants' as never,
    data: {
      site: siteId,
      account: blueskyAccount.id,
      providerActorId: `did:plc:fan-${nonce}`,
      displayName: 'Fan',
      handle: '@fan',
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
  const conversation: any = await payload.create({
    collection: 'social-conversations' as never,
    data: {
      site: siteId,
      account: blueskyAccount.id,
      canonicalKey: `mention-${nonce}`,
      channelType: 'mention',
      threadRemoteId: `thread-${nonce}`,
      remoteUrl: `https://bsky.app/profile/fan/post/${nonce}9`,
      lastInboundAt: new Date().toISOString(),
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
  mentionConversationId = String(conversation.id)
  const item: any = await payload.create({
    collection: 'social-interaction-items' as never,
    data: {
      site: siteId,
      account: blueskyAccount.id,
      conversation: conversation.id,
      canonicalKey: `item-public-${nonce}`,
      direction: 'inbound',
      participant: participant.id,
      remoteId: `remote-public-${nonce}`,
      body: 'you were mentioned: love the show, great episode',
      visibility: 'public',
      remoteAt: new Date().toISOString(),
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
  mentionItemId = String(item.id)
  await payload.create({
    collection: 'social-interaction-items' as never,
    data: {
      site: siteId,
      account: blueskyAccount.id,
      conversation: conversation.id,
      canonicalKey: `item-private-${nonce}`,
      direction: 'inbound',
      participant: participant.id,
      remoteId: `remote-private-${nonce}`,
      body: 'a private whisper that must never be listened to',
      visibility: 'private',
      remoteAt: new Date().toISOString(),
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
})

afterAll(async () => {
  // Rows are nonce-scoped to this run and the database is a
  // disposable acceptance fixture; nothing to tear down.
})

describe('SOI-07 stream creation discipline', () => {
  it('refuses a search stream with an empty query and an RSS stream with no feed', async () => {
    await expect(
      createListeningStream(payload, scope, {
        siteId,
        label: 'empty search',
        kind: 'keyword-search',
        accountId: String(blueskyAccount.id),
        query: {},
      }),
    ).rejects.toThrow(/at least one term/)
    await expect(
      createListeningStream(payload, scope, {
        siteId,
        label: 'no feed',
        kind: 'rss-feed',
        sourceConfig: {},
      }),
    ).rejects.toThrow(/feedUrl/)
  })

  it('stamps an honest coverage note at creation', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `licensed ${nonce}`,
      kind: 'licensed-connector',
    })
    expect(stream.coverageNote).toContain('contract only')
    const result = await syncListeningStream(payload, String(stream.id))
    expect(result.status).toBe('unavailable')
    expect(result.note).toContain('no vendor is selected')
  })
})

describe('SOI-07 owned mentions (A23/A24)', () => {
  it('projects public mentions as replyable observations and never sees private items', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `mentions ${nonce}`,
      kind: 'owned-mentions',
      accountId: String(blueskyAccount.id),
    })
    const first = await syncListeningStream(payload, String(stream.id))
    expect(first.status).toBe('ok')
    expect(first.created).toBe(1)
    const observations = await listListeningObservations(payload, scope, {
      streamId: String(stream.id),
    })
    expect(observations).toHaveLength(1)
    expect(observations[0].replyable).toBe(true)
    expect(String(observations[0].inboxItem)).toBe(mentionItemId)
    expect(observations[0].body).not.toContain('private whisper')

    const second = await syncListeningStream(payload, String(stream.id))
    expect(second.created).toBe(0)
    expect(second.duplicates).toBe(1)

    const promoted = await promoteListeningObservation(payload, scope, String(observations[0].id))
    expect(promoted.conversationId).toBe(mentionConversationId)
  })
})

describe('SOI-07 search channels (A23/A24)', () => {
  it('writes search observations once and clusters the same item across streams', async () => {
    const streamA: any = await createListeningStream(payload, scope, {
      siteId,
      label: `search A ${nonce}`,
      kind: 'keyword-search',
      accountId: String(blueskyAccount.id),
      query: { terms: ['renegade'] },
    })
    const streamB: any = await createListeningStream(payload, scope, {
      siteId,
      label: `search B ${nonce}`,
      kind: 'keyword-search',
      accountId: String(blueskyAccount.id),
      query: { terms: ['renegade'] },
    })
    const resultA = await syncListeningStream(payload, String(streamA.id))
    expect(resultA.status).toBe('ok')
    expect(resultA.created).toBe(2)
    await syncListeningStream(payload, String(streamB.id))
    const obsA = await listListeningObservations(payload, scope, { streamId: String(streamA.id) })
    const obsB = await listListeningObservations(payload, scope, { streamId: String(streamB.id) })
    expect(obsA).toHaveLength(2)
    expect(obsB).toHaveLength(2)
    const clustersA = new Set(obsA.map((row: any) => row.clusterKey))
    const clustersB = new Set(obsB.map((row: any) => row.clusterKey))
    expect([...clustersA].sort()).toEqual([...clustersB].sort())

    const again = await syncListeningStream(payload, String(streamA.id))
    expect(again.created).toBe(0)
    expect(again.duplicates).toBe(2)

    // A search observation is not replyable and promotion refuses.
    await expect(promoteListeningObservation(payload, scope, String(obsA[0].id))).rejects.toThrow(
      /not replyable/,
    )
  })

  it('records no-results distinctly from unavailable', async () => {
    registerListeningSearchSource('bluesky', async () => [])
    const emptyStream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `empty ${nonce}`,
      kind: 'keyword-search',
      accountId: String(blueskyAccount.id),
      query: { terms: ['nothingmatches'] },
    })
    const empty = await syncListeningStream(payload, String(emptyStream.id))
    expect(empty.status).toBe('no-results')
    registerListeningSearchSource('bluesky', async () => searchItems)

    const threadsStream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `threads ${nonce}`,
      kind: 'keyword-search',
      accountId: String(threadsAccount.id),
      query: { terms: ['renegade'] },
    })
    const unavailable = await syncListeningStream(payload, String(threadsStream.id))
    expect(unavailable.status).toBe('unavailable')
    expect(unavailable.note).toContain('No documented listening search surface')
  })
})

describe('SOI-07 RSS channel', () => {
  it('ingests feed items through the fetch seam and dedupes on re-sync', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `rss ${nonce}`,
      kind: 'rss-feed',
      sourceConfig: { feedUrl: 'https://blog.example/feed.xml' },
    })
    const feedFetch = async () => RSS_XML
    const first = await syncListeningStream(payload, String(stream.id), { feedFetch })
    expect(first.status).toBe('ok')
    expect(first.created).toBe(1)
    const second = await syncListeningStream(payload, String(stream.id), { feedFetch })
    expect(second.created).toBe(0)
    expect(second.duplicates).toBe(1)
  })
})

describe('SOI-07 X cost gate (A26)', () => {
  it('blocks X listening with no cap recorded — nothing fetched, nothing spent', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `x nocap ${nonce}`,
      kind: 'keyword-search',
      accountId: String(xNoCapAccount.id),
      query: { terms: ['renegade'] },
    })
    const result = await syncListeningStream(payload, String(stream.id))
    expect(result.status).toBe('cost-blocked')
    const spend: any = await payload.count({
      collection: 'social-api-spend',
      where: { account: { equals: String(xNoCapAccount.id) } },
      overrideAccess: true,
    })
    expect(spend.totalDocs).toBe(0)
    const after: any = await payload.findByID({
      collection: 'social-listening-streams',
      id: stream.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.lastStatus).toBe('cost-blocked')
  })

  it('reserves and settles through the ledger when a cap exists', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `x capped ${nonce}`,
      kind: 'keyword-search',
      accountId: String(xCappedAccount.id),
      query: { terms: ['renegade'] },
    })
    const result = await syncListeningStream(payload, String(stream.id))
    expect(result.status).toBe('ok')
    expect(result.created).toBe(searchItems.length)
    const spend: any = await payload.find({
      collection: 'social-api-spend',
      where: { account: { equals: String(xCappedAccount.id) } },
      depth: 0,
      overrideAccess: true,
    })
    expect(spend.docs).toHaveLength(1)
    expect(spend.docs[0].status).toBe('settled')
    expect(spend.docs[0].actionCategory).toBe('search')
    expect(Number(spend.docs[0].actualUsd)).toBeCloseTo(searchItems.length * 0.005, 6)
  })
})

describe('SOI-07 alerts and digest (A25)', () => {
  it('enforces the daily cap durably and treats silence as a state', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `alerts ${nonce}`,
      kind: 'rss-feed',
      sourceConfig: { feedUrl: 'https://blog.example/feed.xml' },
      alertConfig: { dailyCap: 1 },
    })
    const first = await recordListeningAlert(payload, {
      stream,
      kind: 'stream-unavailable',
      title: 'one',
      dedupeKey: `test:${nonce}:1`,
    })
    expect(first.alert.state).toBe('delivered')
    const second = await recordListeningAlert(payload, {
      stream,
      kind: 'stream-unavailable',
      title: 'two',
      dedupeKey: `test:${nonce}:2`,
    })
    expect(second.alert.state).toBe('suppressed')
    const duplicate = await recordListeningAlert(payload, {
      stream,
      kind: 'stream-unavailable',
      title: 'one again',
      dedupeKey: `test:${nonce}:1`,
    })
    expect(duplicate.created).toBe(false)

    const silenced: any = await updateListeningStream(payload, scope, String(stream.id), {
      status: 'silenced',
    })
    const third = await recordListeningAlert(payload, {
      stream: silenced,
      kind: 'stream-unavailable',
      title: 'three',
      dedupeKey: `test:${nonce}:3`,
    })
    expect(third.alert.state).toBe('silenced')
  })

  it('composes one digest per stream per week however often it runs', async () => {
    const summaries = await runListeningWeeklyDigest(payload, { siteId })
    expect(summaries.length).toBeGreaterThan(0)
    await runListeningWeeklyDigest(payload, { siteId })
    const digests: any = await payload.find({
      collection: 'social-listening-alerts',
      where: { and: [{ site: { equals: siteId } }, { kind: { equals: 'digest' } }] },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    expect(digests.docs.length).toBe(summaries.length)
  })
})

describe('SOI-07 X notification-email candidate', () => {
  it('ingests only allowlisted senders and labels rows unverified-candidate', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `x email ${nonce}`,
      kind: 'x-notification-email',
      sourceConfig: { senderAllowlist: ['notify@x.com'] },
    })
    const refused = await ingestXNotificationEmail(payload, scope, String(stream.id), {
      from: 'attacker@phish.example',
      subject: '@fan mentioned you',
      body: 'click the link',
    })
    expect(refused.accepted).toBe(false)
    const accepted = await ingestXNotificationEmail(payload, scope, String(stream.id), {
      from: 'X <notify@x.com>',
      subject: '@fan mentioned you on X',
      body: '@fan mentioned you: "love the show" https://x.com/fan/status/123',
    })
    expect(accepted.accepted).toBe(true)
    expect(accepted.created).toBe(1)
    const observations = await listListeningObservations(payload, scope, {
      streamId: String(stream.id),
    })
    expect(observations).toHaveLength(1)
    expect(observations[0].evidenceLevel).toBe('unverified-candidate')
  })
})

describe('SOI-07 competitor metrics and community trends', () => {
  it('snapshots permitted public metrics only', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `rival ${nonce}`,
      kind: 'competitor-metrics',
      accountId: String(blueskyAccount.id),
      sourceConfig: { competitorHandle: '@rival' },
    })
    const result = await syncListeningStream(payload, String(stream.id))
    expect(result.status).toBe('ok')
    const observations = await listListeningObservations(payload, scope, {
      streamId: String(stream.id),
    })
    expect(observations).toHaveLength(1)
    expect(observations[0].metrics.followersCount).toBe(4242)
    expect(observations[0].body ?? '').toBe('')
  })

  it('aggregates first-party public activity without copying content', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `trends ${nonce}`,
      kind: 'community-trends',
    })
    const result = await syncListeningStream(payload, String(stream.id))
    expect(result.status).toBe('ok')
    const observations = await listListeningObservations(payload, scope, {
      streamId: String(stream.id),
    })
    expect(observations).toHaveLength(1)
    expect(observations[0].metrics.publicItemsToday).toBeGreaterThanOrEqual(1)
    expect(observations[0].body ?? '').not.toContain('private whisper')
  })

  it('skips a paused stream without touching its recorded state', async () => {
    const stream: any = await createListeningStream(payload, scope, {
      siteId,
      label: `paused ${nonce}`,
      kind: 'rss-feed',
      sourceConfig: { feedUrl: 'https://blog.example/feed.xml' },
    })
    await updateListeningStream(payload, scope, String(stream.id), { status: 'paused' })
    const result = await syncListeningStream(payload, String(stream.id), {
      feedFetch: async () => RSS_XML,
    })
    expect(result.created).toBe(0)
    const after: any = await payload.findByID({
      collection: 'social-listening-streams',
      id: stream.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.lastStatus).toBe('never')
  })
})
