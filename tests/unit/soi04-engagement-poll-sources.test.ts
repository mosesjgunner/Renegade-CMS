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

import { registerTelegramEngagement } from '../../src/modules/social/engagement-telegram'
import { registerDiscordEngagement } from '../../src/modules/social/engagement-discord'
import { registerThreadsEngagement } from '../../src/modules/social/engagement-threads'
import { registerLinkedInEngagement } from '../../src/modules/social/engagement-linkedin'
import { registerGoogleBusinessEngagement } from '../../src/modules/social/engagement-google'
import { registerMetaEngagement } from '../../src/modules/social/engagement-meta'
import { inboundPollSourceFor } from '../../src/modules/social/inbound-poll'

/**
 * SOI-04 — tranche-two poll-source contracts.
 *
 * Each read source runs against a stubbed provider: cursors
 * round-trip through the engine's opaque string, private
 * conversations project as `direct` + private visibility keyed
 * on the participant identity both transports share, reviews
 * project as `review` items, and own-authored content is
 * excluded where the provider returns it.
 */

registerTelegramEngagement()
registerDiscordEngagement()
registerThreadsEngagement()
registerLinkedInEngagement()
registerGoogleBusinessEngagement()
registerMetaEngagement()

type Route = { match: string; status?: number; body?: unknown }
let calls: string[] = []

function stubFetch(routes: Route[]) {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push(url)
      const route = routes.find((candidate) => url.includes(candidate.match))
      if (!route) throw new Error(`unexpected fetch ${url} (${init?.method ?? 'GET'})`)
      // POST routes (getUpdates) carry their parameters in the body.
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
  credentialRegistry.clear()
})

const baseAccount = (patch: Record<string, unknown>) => ({
  id: 'acc',
  site: 'site-1',
  handle: 'renegade',
  connectionReference: 'test:acc',
  ...patch,
})

describe('telegram updates poll', () => {
  it('projects private chats as direct/private and groups as public, advancing the offset cursor', async () => {
    credentialRegistry.set('test:acc', { botToken: '4242:secret' })
    stubFetch([
      {
        match: '/getUpdates',
        body: {
          ok: true,
          result: [
            {
              update_id: 10,
              message: {
                message_id: 5,
                date: 1_700_000_000,
                chat: { id: 555, type: 'private' },
                from: { id: 555, first_name: 'Jo' },
                text: 'help please',
              },
            },
            {
              update_id: 11,
              message: {
                message_id: 6,
                date: 1_700_000_100,
                chat: { id: -1001234, type: 'supergroup' },
                from: { id: 777, first_name: 'Sam', username: 'sam' },
                text: 'nice stream',
                reply_to_message: { message_id: 2 },
              },
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('telegram', 'updates')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'telegram', externalAccountId: '4242' }),
      overlapSeconds: 300,
    })
    expect(page.items).toHaveLength(2)
    expect(page.items[0]).toMatchObject({
      channelType: 'direct',
      visibility: 'private',
      threadRemoteId: '555',
      body: 'help please',
    })
    expect(page.items[1]).toMatchObject({
      channelType: 'public-comment',
      visibility: 'public',
      threadRemoteId: '-1001234',
      parentRemoteId: '2',
    })
    expect(page.nextCursor).toBe('12')
    expect(page.complete).toBe(true)
  })
})

describe('discord poll sources', () => {
  it('walks configured guild channels oldest-first and excludes the bot', async () => {
    credentialRegistry.set('test:acc', { botToken: 'bt', channelIds: 'chan-1' })
    stubFetch([
      {
        match: '/channels/chan-1/messages',
        body: [
          {
            id: 'm-3',
            author: { id: 'user-7', username: 'jo' },
            content: 'third',
            timestamp: '2026-12-18T10:02:00Z',
          },
          { id: 'm-2', author: { id: '900' }, content: 'own', timestamp: '2026-12-18T10:01:00Z' },
          {
            id: 'm-1',
            author: { id: 'user-7', username: 'jo' },
            content: 'first',
            timestamp: '2026-12-18T10:00:00Z',
          },
        ],
      },
    ])
    const source = inboundPollSourceFor('discord', 'messages')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'discord', externalAccountId: '900' }),
      overlapSeconds: 300,
    })
    expect(page.items.map((item) => item.remoteObjectId)).toEqual(['m-1', 'm-3'])
    expect(page.complete).toBe(true)
  })

  it('projects bot DM channels as direct/private conversations', async () => {
    credentialRegistry.set('test:acc', { botToken: 'bt' })
    stubFetch([
      {
        match: '/users/@me/channels',
        body: [{ id: 'dm-1', recipients: [{ id: 'user-7' }] }],
      },
      {
        match: '/channels/dm-1/messages',
        body: [
          {
            id: 'dm-m1',
            author: { id: 'user-7', username: 'jo' },
            content: 'dm hello',
            timestamp: '2026-12-18T10:00:00Z',
          },
        ],
      },
    ])
    const source = inboundPollSourceFor('discord', 'conversations')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'discord', externalAccountId: '900' }),
      overlapSeconds: 300,
    })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      channelType: 'direct',
      visibility: 'private',
      threadRemoteId: 'dm-1',
    })
  })
})

describe('threads replies poll', () => {
  it('walks own threads’ conversations and excludes own replies', async () => {
    credentialRegistry.set('test:acc', { accessToken: 'tok' })
    stubFetch([
      { match: '/th-user/threads?', body: { data: [{ id: 'post-1' }] } },
      {
        match: '/post-1/conversation',
        body: {
          data: [
            { id: 'post-1', username: 'renegade', text: 'root', timestamp: '2026-12-18T10:00:00Z' },
            {
              id: 'r-1',
              username: 'fan',
              text: 'great post',
              timestamp: '2026-12-18T10:01:00Z',
              reply_to_id: 'post-1',
            },
            {
              id: 'r-2',
              username: 'renegade',
              text: 'own reply',
              timestamp: '2026-12-18T10:02:00Z',
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('threads', 'replies')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'threads', externalAccountId: 'th-user' }),
      overlapSeconds: 300,
    })
    expect(page.items.map((item) => item.remoteObjectId)).toEqual(['r-1'])
    expect(page.items[0]).toMatchObject({ threadRemoteId: 'post-1', parentRemoteId: 'post-1' })
  })
})

describe('linkedin comments poll', () => {
  it('projects org post comments and one level of replies, excluding the org itself', async () => {
    credentialRegistry.set('test:acc', { accessToken: 'tok' })
    const org = 'urn:li:organization:12345'
    stubFetch([
      { match: '/posts?', body: { elements: [{ id: 'urn:li:share:700' }] } },
      {
        match: '/socialActions/urn%3Ali%3Ashare%3A700/comments',
        body: {
          elements: [
            {
              id: 'urn:li:comment:(urn:li:activity:700,55)',
              actor: 'urn:li:person:abc',
              message: { text: 'question here' },
              created: { time: 1_700_000_000_000 },
            },
            {
              id: 'urn:li:comment:(urn:li:activity:700,56)',
              actor: org,
              message: { text: 'own comment' },
              created: { time: 1_700_000_100_000 },
            },
          ],
          paging: { start: 0, count: 2 },
        },
      },
      { match: '/comments?', body: { elements: [] } },
    ])
    const source = inboundPollSourceFor('linkedin', 'comments')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'linkedin', externalAccountId: '12345' }),
      overlapSeconds: 300,
    })
    const bodies = page.items.map((item) => item.body)
    expect(bodies).toContain('question here')
    expect(bodies).not.toContain('own comment')
    expect(page.complete).toBe(true)
  })
})

describe('google reviews poll', () => {
  it('projects reviews as review-channel items keyed on the location', async () => {
    credentialRegistry.set('test:acc', { accessToken: 'tok' })
    const location = 'accounts/111/locations/222'
    stubFetch([
      {
        match: '/reviews?',
        body: {
          reviews: [
            {
              name: `${location}/reviews/abc`,
              reviewer: { displayName: 'Pat' },
              starRating: 'FIVE',
              comment: 'Great donuts',
              createTime: '2026-12-18T10:00:00Z',
              updateTime: '2026-12-18T10:00:00Z',
            },
            {
              name: `${location}/reviews/def`,
              reviewer: { isAnonymous: true },
              starRating: 'ONE',
              createTime: '2026-12-18T11:00:00Z',
              updateTime: '2026-12-18T11:00:00Z',
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('google-business', 'reviews')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'google-business', externalAccountId: location }),
      overlapSeconds: 300,
    })
    expect(page.items).toHaveLength(2)
    expect(page.items[0]).toMatchObject({
      channelType: 'review',
      threadRemoteId: location,
      body: 'Great donuts',
    })
    expect(page.items[0].participant?.displayName).toBe('Pat')
    expect(page.items[1].body).toBe('')
    expect(page.complete).toBe(true)
  })
})

describe('meta conversations poll', () => {
  it('projects Messenger DMs as direct/private items keyed on the participant PSID', async () => {
    credentialRegistry.set('test:acc', { pageToken: 'ptok' })
    stubFetch([
      {
        match: '/page-1/conversations',
        body: {
          data: [
            {
              id: 'conv-1',
              senders: { data: [{ id: 'page-1' }, { id: 'psid-9', name: 'Jo' }] },
              updated_time: '2026-12-18T10:00:00Z',
            },
          ],
        },
      },
      {
        match: '/conv-1/messages',
        body: {
          data: [
            {
              id: 'mid-2',
              message: 'our earlier answer',
              from: { id: 'page-1' },
              created_time: '2026-12-18T10:01:00Z',
            },
            {
              id: 'mid-1',
              message: 'question?',
              from: { id: 'psid-9', name: 'Jo' },
              created_time: '2026-12-18T10:00:00Z',
            },
          ],
        },
      },
    ])
    const source = inboundPollSourceFor('facebook', 'conversations')!
    const page = await source.fetchPage({
      account: baseAccount({ network: 'facebook', externalAccountId: 'page-1' }),
      overlapSeconds: 300,
    })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      channelType: 'direct',
      visibility: 'private',
      threadRemoteId: 'psid-9',
      body: 'question?',
    })
  })
})
