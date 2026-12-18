import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return [{ address: hostname, family: 4 }]
    if (hostname === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
    return [{ address: '93.184.216.34', family: 4 }]
  }),
}))

const credentialRegistry = vi.hoisted(() => new Map<string, Record<string, string>>())
vi.mock('../../src/modules/social/provider-runtime', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/modules/social/provider-runtime')>()
  return {
    ...original,
    credentialsForSocialAccount: (reference: string | null) =>
      credentialRegistry.get(reference ?? '') ?? null,
  }
})
const __setCredentialsForTests = (reference: string, credentials: Record<string, string>) =>
  credentialRegistry.set(reference, credentials)

import { registerBlueskyEngagement } from '../../src/modules/social/engagement-bluesky'
import { registerMastodonEngagement } from '../../src/modules/social/engagement-mastodon'
import { registerYouTubeEngagement } from '../../src/modules/social/engagement-youtube'
import { registerMetaEngagement } from '../../src/modules/social/engagement-meta'
import { inboundPollSourceFor } from '../../src/modules/social/inbound-poll'

/**
 * SOI-03 — per-network poll-source contract tests (A09/A11).
 *
 * Each tranche-one read source is exercised against a stubbed
 * provider: pagination cursors round-trip through the SOI-02
 * engine's opaque cursor string, partial threads flatten onto the
 * publication's conversation key, own-authored content is excluded
 * (the executor projects our sends; the poller must not re-ingest
 * them as inbound), and provider failures throw so the engine can
 * back off without advancing the checkpoint.
 */

registerBlueskyEngagement()
registerMastodonEngagement()
registerYouTubeEngagement()
registerMetaEngagement()

type Route = { match: string; status?: number; body?: unknown }
let calls: string[] = []

function stubFetch(routes: Route[]) {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      calls.push(url)
      const route = routes.find((candidate) => url.includes(candidate.match))
      if (!route) throw new Error(`unexpected fetch ${url}`)
      return new Response(JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

beforeEach(() => {
  vi.unstubAllGlobals()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const blueskyAccount = {
  id: 'acc-bsky',
  site: 'site-1',
  network: 'bluesky',
  externalAccountId: 'did:plc:own',
  handle: 'renegade.bsky.social',
  connectionReference: 'test:acc-bsky',
}

describe('bluesky notifications source', () => {
  it('maps reply and mention notifications, skipping own and non-post reasons', async () => {
    __setCredentialsForTests('test:acc-bsky', {
      service: 'https://bsky.social',
      identifier: 'renegade.bsky.social',
      appPassword: 'app-password',
    })
    stubFetch([
      {
        match: 'createSession',
        body: {
          accessJwt: 'jwt',
          refreshJwt: 'r',
          did: 'did:plc:own',
          handle: 'renegade.bsky.social',
        },
      },
      {
        match: 'listNotifications',
        body: {
          cursor: 'cur-2',
          notifications: [
            {
              uri: 'at://did:plc:other/app.bsky.feed.post/r1',
              author: { did: 'did:plc:other', handle: 'jamie.bsky.social', displayName: 'Jamie' },
              reason: 'reply',
              record: {
                $type: 'app.bsky.feed.post',
                text: 'Great show',
                createdAt: '2026-12-17T10:00:00.000Z',
                reply: {
                  root: { uri: 'at://did:plc:own/app.bsky.feed.post/root1' },
                  parent: { uri: 'at://did:plc:own/app.bsky.feed.post/root1' },
                },
              },
              indexedAt: '2026-12-17T10:00:01.000Z',
            },
            {
              uri: 'at://did:plc:fan/app.bsky.feed.post/m1',
              author: { did: 'did:plc:fan', handle: 'fan.bsky.social' },
              reason: 'mention',
              record: {
                $type: 'app.bsky.feed.post',
                text: '@renegade.bsky.social hi',
                createdAt: '2026-12-17T11:00:00.000Z',
              },
              indexedAt: '2026-12-17T11:00:01.000Z',
            },
            {
              uri: 'at://did:plc:own/app.bsky.feed.post/self',
              author: { did: 'did:plc:own', handle: 'renegade.bsky.social' },
              reason: 'reply',
              record: {
                $type: 'app.bsky.feed.post',
                text: 'self note',
                createdAt: '2026-12-17T12:00:00.000Z',
              },
              indexedAt: '2026-12-17T12:00:01.000Z',
            },
            {
              uri: 'at://did:plc:other/app.bsky.feed.post/l1',
              author: { did: 'did:plc:other', handle: 'jamie.bsky.social' },
              reason: 'like',
              record: { $type: 'app.bsky.feed.like' },
              indexedAt: '2026-12-17T12:30:00.000Z',
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('bluesky', 'notifications')
    expect(source).not.toBeNull()
    const page = await source!.fetchPage({ account: blueskyAccount, overlapSeconds: 300 })
    expect(page.items).toHaveLength(2)
    expect(page.items[0]).toMatchObject({
      remoteObjectId: 'at://did:plc:other/app.bsky.feed.post/r1',
      channelType: 'public-comment',
      threadRemoteId: 'at://did:plc:own/app.bsky.feed.post/root1',
      body: 'Great show',
    })
    expect(page.items[1]).toMatchObject({
      channelType: 'mention',
      body: '@renegade.bsky.social hi',
    })
    expect(page.nextCursor).toBe('cur-2')
    expect(page.complete).toBe(false)
  })
})

describe('mastodon notifications + comments sources', () => {
  const account = {
    id: 'acc-mas',
    site: 'site-1',
    network: 'mastodon',
    externalAccountId: '109',
    handle: 'renegade',
    connectionReference: 'test:acc-mas',
  }

  it('maps mention notifications onto the replied-to status thread', async () => {
    __setCredentialsForTests('test:acc-mas', {
      instanceUrl: 'https://mastodon.social',
      token: 'tok',
    })
    stubFetch([
      {
        match: '/api/v1/notifications',
        body: [
          {
            id: 'n1',
            type: 'mention',
            status: {
              id: 's-100',
              content: '<p>Love the show</p>',
              created_at: '2026-12-17T10:00:00.000Z',
              in_reply_to_id: 's-own-1',
              url: 'https://mastodon.social/@jamie/s-100',
              account: {
                id: '200',
                acct: 'jamie',
                displayName: 'Jamie',
                url: 'https://mastodon.social/@jamie',
              },
            },
          },
          {
            id: 'n2',
            type: 'mention',
            status: {
              id: 's-101',
              content: '<p>@renegade hello</p>',
              created_at: '2026-12-17T11:00:00.000Z',
              in_reply_to_id: null,
              account: { id: '201', acct: 'fan' },
            },
          },
        ],
      },
    ])
    const source = inboundPollSourceFor('mastodon', 'notifications')
    const page = await source!.fetchPage({ account, overlapSeconds: 300 })
    expect(page.items).toHaveLength(2)
    expect(page.items[0]).toMatchObject({
      remoteObjectId: 's-100',
      channelType: 'public-comment',
      threadRemoteId: 's-own-1',
      parentRemoteId: 's-own-1',
    })
    expect(page.items[1]).toMatchObject({ channelType: 'mention', threadRemoteId: 's-101' })
    expect(page.complete).toBe(true)
  })

  it('flattens context descendants and excludes own replies', async () => {
    __setCredentialsForTests('test:acc-mas', {
      instanceUrl: 'https://mastodon.social',
      token: 'tok',
    })
    stubFetch([
      {
        match: '/api/v1/accounts/109/statuses',
        body: [{ id: 'own-1', account: { id: '109' } }],
      },
      {
        match: '/api/v1/statuses/own-1/context',
        body: {
          ancestors: [],
          descendants: [
            {
              id: 'd-1',
              content: '<p>First reply</p>',
              created_at: '2026-12-17T10:00:00.000Z',
              edited_at: '2026-12-17T10:05:00.000Z',
              in_reply_to_id: 'own-1',
              account: { id: '200', acct: 'jamie' },
            },
            {
              id: 'd-2',
              content: '<p>Our own follow-up</p>',
              created_at: '2026-12-17T10:10:00.000Z',
              in_reply_to_id: 'd-1',
              account: { id: '109', acct: 'renegade' },
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('mastodon', 'comments')
    const page = await source!.fetchPage({ account, overlapSeconds: 300 })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ remoteObjectId: 'd-1', threadRemoteId: 'own-1' })
    // Edit convergence: the version rides edited_at, not created_at.
    expect(page.items[0].version).toBe(Date.parse('2026-12-17T10:05:00.000Z'))
  })
})

describe('youtube comments source', () => {
  const account = {
    id: 'acc-yt',
    site: 'site-1',
    network: 'youtube',
    externalAccountId: 'UC-own',
    handle: 'Renegade',
    connectionReference: 'test:acc-yt',
  }

  it('walks uploads → videos → comment threads across cursor pages', async () => {
    __setCredentialsForTests('test:acc-yt', { accessToken: 'yt-token' })
    stubFetch([
      {
        match: '/channels?',
        body: { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU-own' } } }] },
      },
      {
        match: '/playlistItems?',
        body: { items: [{ contentDetails: { videoId: 'vid-1' } }], nextPageToken: undefined },
      },
      {
        match: '/commentThreads?',
        body: {
          items: [
            {
              snippet: {
                videoId: 'vid-1',
                totalReplyCount: 1,
                topLevelComment: {
                  id: 'c-1',
                  snippet: {
                    textOriginal: 'Top comment',
                    authorDisplayName: 'Jamie',
                    authorChannelId: { value: 'UC-jamie' },
                    publishedAt: '2026-12-17T10:00:00.000Z',
                    updatedAt: '2026-12-17T10:00:00.000Z',
                  },
                },
              },
              replies: {
                comments: [
                  {
                    id: 'c-2',
                    snippet: {
                      textOriginal: 'A reply',
                      authorDisplayName: 'Fan',
                      authorChannelId: { value: 'UC-fan' },
                      parentId: 'c-1',
                      publishedAt: '2026-12-17T10:30:00.000Z',
                      updatedAt: '2026-12-17T10:30:00.000Z',
                    },
                  },
                ],
              },
            },
            {
              snippet: {
                videoId: 'vid-1',
                totalReplyCount: 0,
                topLevelComment: {
                  id: 'c-own',
                  snippet: {
                    textOriginal: 'Our own pinned note',
                    authorChannelId: { value: 'UC-own' },
                    publishedAt: '2026-12-17T09:00:00.000Z',
                    updatedAt: '2026-12-17T09:00:00.000Z',
                  },
                },
              },
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('youtube', 'comments')
    const page = await source!.fetchPage({ account, overlapSeconds: 300 })
    expect(page.items.map((item) => item.remoteObjectId)).toEqual(['c-1', 'c-2'])
    expect(page.items[1]).toMatchObject({ threadRemoteId: 'vid-1', parentRemoteId: 'c-1' })
    expect(page.complete).toBe(true)
  })

  it('throws a quota-shaped error the engine can back off on', async () => {
    __setCredentialsForTests('test:acc-yt', { accessToken: 'yt-token' })
    stubFetch([
      {
        match: '/channels?',
        status: 403,
        body: { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } },
      },
    ])
    const source = inboundPollSourceFor('youtube', 'comments')
    await expect(source!.fetchPage({ account, overlapSeconds: 300 })).rejects.toMatchObject({
      retryAfterSeconds: expect.any(Number),
    })
  })
})

describe('facebook comments source', () => {
  const account = {
    id: 'acc-fb',
    site: 'site-1',
    network: 'facebook',
    externalAccountId: 'page-1',
    handle: 'Renegade Page',
    connectionReference: 'test:acc-fb',
  }

  it('flattens post comments and replies, excluding the Page itself', async () => {
    __setCredentialsForTests('test:acc-fb', { pageToken: 'page-token' })
    stubFetch([
      { match: '/page-1/posts?', body: { data: [{ id: 'post-1' }] } },
      {
        match: '/post-1/comments?',
        body: {
          data: [
            {
              id: 'fc-1',
              message: 'Nice post',
              from: { id: 'user-1', name: 'Jamie' },
              created_time: '2026-12-17T10:00:00+0000',
              comments: {
                data: [
                  {
                    id: 'fc-2',
                    message: 'Agreed',
                    from: { id: 'user-2', name: 'Fan' },
                    created_time: '2026-12-17T10:05:00+0000',
                  },
                ],
              },
            },
            {
              id: 'fc-own',
              message: 'Page reply',
              from: { id: 'page-1', name: 'Renegade Page' },
              created_time: '2026-12-17T10:06:00+0000',
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('facebook', 'comments')
    const page = await source!.fetchPage({ account, overlapSeconds: 300 })
    expect(page.items.map((item) => item.remoteObjectId)).toEqual(['fc-1', 'fc-2'])
    expect(page.items[1].parentRemoteId).toBe('fc-1')
    expect(page.items[0].threadRemoteId).toBe('post-1')
  })
})
