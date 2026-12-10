import { describe, it, expect, afterEach, vi } from 'vitest'
import { DiscordAdapter } from '@/modules/social/adapters/discord'
import { FacebookAdapter } from '@/modules/social/adapters/facebook'
import { InstagramAdapter } from '@/modules/social/adapters/instagram'
import { ThreadsAdapter } from '@/modules/social/adapters/threads'
import { LinkedInAdapter } from '@/modules/social/adapters/linkedin'
import { PinterestAdapter } from '@/modules/social/adapters/pinterest'
import { TelegramAdapter } from '@/modules/social/adapters/telegram'
import { XAdapter } from '@/modules/social/adapters/x'
import type { AuthContext, MediaResolver, SocialVariant } from '@/modules/social/contracts'

// HARD-05 / F-3: socialFetch now resolves DNS through the shared
// safeFetch boundary before dispatching. This suite stubs fetch to
// keep the network fake; the resolver is stubbed to match — public
// fixture addresses for public hostnames, loopback for loopback —
// so the SSRF preflight sees the same fake network fetch does.
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('node:dns/promises')
  return {
    ...actual,
    lookup: async (hostname: string) => {
      if (hostname === 'localhost' || hostname === '127.0.0.1')
        return [{ address: '127.0.0.1', family: 4 }]
      if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return [{ address: hostname, family: 4 }]
      return [{ address: '93.184.216.34', family: 4 }]
    },
  }
})

/**
 * RC3-SOC: receipt honesty for the five adapters flagged by the
 * 2026-11-26 social-adapter audit (2 DEFECT, 3 SUSPECT). The rule,
 * matching the YouTube/TikTok receipt discipline: 'published' only on
 * identifiers the platform actually returned; a receipt URL only from
 * a real platform ID / permalink, never constructed or invented; an
 * unconfirmable outcome is 'unknown', never 'published'.
 *
 * RC4-07 extends the same discipline to the three adapters the RC4-07
 * audit found still short of it (Pinterest, X, Telegram): a missing-ID
 * 2xx is 'unknown', and a network failure after the creating call was
 * sent is 'unknown' with remoteOutcome 'unknown' — never a blindly
 * retryable known failure.
 */

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

const mockMediaResolver: MediaResolver = {
  resolveUrl: async (assetId: string) => `https://cdn.renegade.media/${assetId}.jpg`,
  resolveBuffer: async (assetId: string) => ({
    buffer: Buffer.from(`mock-binary-${assetId}`),
    mimeType: 'image/jpeg',
    fileName: `${assetId}.jpg`,
  }),
}

function makeVariant(overrides: Partial<SocialVariant>): SocialVariant {
  return {
    id: 'var-soc',
    accountId: 'acc-soc',
    network: 'discord',
    text: 'Receipt honesty test post',
    attachments: [],
    status: 'publishing',
    idempotencyKey: 'idem-soc',
    ...overrides,
  }
}

describe('DiscordAdapter receipt honesty (DEFECT fix)', () => {
  const adapter = new DiscordAdapter()
  const webhookAuth: AuthContext = {
    accountId: 'acc-dc',
    accountHandle: 'Renegade Guild',
    network: 'discord',
    credentials: { webhookUrl: 'https://discord.com/api/webhooks/123/token_abc' },
  }

  it('returns unknown — never an invented msg-<timestamp> ID — when the response has no message ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({}),
    } as unknown as Response)

    const result = await adapter.publish(makeVariant({ network: 'discord' }), webhookAuth)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.kind).toBe('remote-unknown')
      expect(result.error.remoteOutcome).toBe('unknown')
    }
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('msg-')
    expect(serialized).not.toContain('discord.com/channels')
  })

  it('publishes with the real ID but no URL when the response lacks a channel ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ id: '111222333444555' }),
    } as unknown as Response)

    const result = await adapter.publish(makeVariant({ network: 'discord' }), webhookAuth)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('111222333444555')
      expect(result.remoteUrl).toBeUndefined()
      expect(result.receipt).toBeUndefined()
    }
  })

  it('fetchPost reads the real message back and builds the URL from its real IDs', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        id: 'msg-42',
        channel_id: 'chan-555',
        guild_id: 'guild-777',
        content: 'hello from discord',
        timestamp: '2026-11-26T12:00:00.000Z',
      }),
    } as unknown as Response)
    globalThis.fetch = fetchMock

    const auth: AuthContext = {
      accountId: 'acc-dc',
      accountHandle: 'chan-555',
      network: 'discord',
      credentials: { botToken: 'bot-token-xyz', channelId: 'chan-555' },
    }

    const post = await adapter.fetchPost('msg-42', auth)
    expect(post.remoteId).toBe('msg-42')
    expect(post.remoteUrl).toBe('https://discord.com/channels/guild-777/chan-555/msg-42')
    expect(post.text).toBe('hello from discord')
    expect(post.publishedAt.toISOString()).toBe('2026-11-26T12:00:00.000Z')
    // HARD-05 / F-3: safeFetch hands fetch a URL object, not a string.
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).includes('/channels/chan-555/messages/msg-42') && init?.method === 'GET',
      ),
    ).toBe(true)
  })

  it('fetchPost throws honestly when no destination is configured', async () => {
    const auth: AuthContext = {
      accountId: 'acc-dc',
      accountHandle: 'Renegade Guild',
      network: 'discord',
      credentials: {},
    }
    await expect(adapter.fetchPost('msg-42', auth)).rejects.toThrow()
  })

  it('editPost refuses to fabricate a receipt URL when the edit response has no channel ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ id: 'msg-999' }),
    } as unknown as Response)

    await expect(
      adapter.editPost('msg-999', makeVariant({ network: 'discord' }), webhookAuth),
    ).rejects.toThrow('channel ID')
  })
})

describe('FacebookAdapter scheduling honesty (DEFECT fix)', () => {
  const adapter = new FacebookAdapter()
  const auth: AuthContext = {
    accountId: 'page_98765',
    accountHandle: 'Renegade Page',
    network: 'facebook',
    credentials: { pageId: 'page_98765', pageToken: 'page-token-abc' },
  }

  it('refuses a natively scheduled post before any Graph call', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock

    const result = await adapter.publish(
      makeVariant({
        network: 'facebook',
        platformSettings: { pageId: 'page_98765', scheduledPublishTime: 1799999999 },
      }),
      auth,
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.error.kind).toBe('unsupported')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses an unpublished (published=false) post before any Graph call', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock

    const result = await adapter.publish(
      makeVariant({
        network: 'facebook',
        platformSettings: { pageId: 'page_98765', published: false },
      }),
      auth,
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.error.kind).toBe('unsupported')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a scheduled photo post too — the refusal precedes every publish path', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock

    const result = await adapter.publish(
      makeVariant({
        network: 'facebook',
        attachments: [{ mediaAssetId: 'photo-1', role: 'image' }],
        platformSettings: { pageId: 'page_98765', scheduledPublishTime: 1799999999 },
      }),
      auth,
      mockMediaResolver,
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.error.kind).toBe('unsupported')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('an immediate feed post still publishes and never sends scheduling fields to Graph', async () => {
    let sentBody: Record<string, unknown> = {}
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(init?.body as string)
      return new Response(JSON.stringify({ id: 'page_98765_post_42' }), { status: 200 })
    })

    const result = await adapter.publish(
      makeVariant({ network: 'facebook', platformSettings: { pageId: 'page_98765' } }),
      auth,
    )
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('page_98765_post_42')
    }
    expect(sentBody).not.toHaveProperty('scheduled_publish_time')
    expect(sentBody).not.toHaveProperty('published')
  })
})

describe('InstagramAdapter permalink receipt (SUSPECT fix)', () => {
  const adapter = new InstagramAdapter()
  const auth: AuthContext = {
    accountId: 'ig-account-123',
    accountHandle: 'renegade_media',
    network: 'instagram',
    credentials: { igUserId: '17841400000000001', accessToken: 'IGAA_test_token' },
  }
  const variant = makeVariant({
    network: 'instagram',
    attachments: [{ mediaAssetId: 'hero', role: 'image' }],
  })

  function mockInstagramFlow(permalinkResponse: () => Response) {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'cont_soc_1' }), { status: 200 })
      }
      if (url.includes('fields=status_code')) {
        return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 })
      }
      if (url.endsWith('/media_publish')) {
        return new Response(JSON.stringify({ id: 'ig_media_777' }), { status: 200 })
      }
      if (url.includes('fields=permalink')) {
        return permalinkResponse()
      }
      return new Response('Not Found', { status: 404 })
    })
  }

  it('stores the platform permalink, not a constructed /p/{media ID} URL', async () => {
    mockInstagramFlow(
      () =>
        new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/CRealShortcode/' }), {
          status: 200,
        }),
    )

    const result = await adapter.publish(variant, auth, mockMediaResolver)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('ig_media_777')
      expect(result.remoteUrl).toBe('https://www.instagram.com/p/CRealShortcode/')
      expect(result.remoteUrl).not.toContain('ig_media_777')
      expect(result.receipt?.remoteUrl).toBe('https://www.instagram.com/p/CRealShortcode/')
    }
  })

  it('publishes with no URL when the permalink cannot be obtained', async () => {
    mockInstagramFlow(() => new Response('Not Found', { status: 404 }))

    const result = await adapter.publish(variant, auth, mockMediaResolver)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('ig_media_777')
      expect(result.remoteUrl).toBeUndefined()
      expect(result.receipt).toBeUndefined()
    }
    expect(JSON.stringify(result)).not.toContain('instagram.com/p/ig_media_777')
  })
})

describe('ThreadsAdapter permalink receipt (SUSPECT fix)', () => {
  const adapter = new ThreadsAdapter()
  const auth: AuthContext = {
    accountId: 'th-account-123',
    accountHandle: 'renegadethreads',
    network: 'threads',
    credentials: { threadsUserId: 'th_user_4444', accessToken: 'TH_test_token' },
  }
  const variant = makeVariant({ network: 'threads' })

  function mockThreadsFlow(permalinkResponse: () => Response) {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/threads')) {
        return new Response(JSON.stringify({ id: 'th_cont_1' }), { status: 200 })
      }
      if (url.includes('fields=status')) {
        return new Response(JSON.stringify({ status: 'FINISHED' }), { status: 200 })
      }
      if (url.endsWith('/threads_publish')) {
        return new Response(JSON.stringify({ id: 'th_post_888' }), { status: 200 })
      }
      if (url.includes('fields=permalink')) {
        return permalinkResponse()
      }
      return new Response('Not Found', { status: 404 })
    })
  }

  it('stores the platform permalink, not a constructed /t/{post ID} URL', async () => {
    mockThreadsFlow(
      () =>
        new Response(
          JSON.stringify({ permalink: 'https://www.threads.net/@renegade/post/CRealCode' }),
          { status: 200 },
        ),
    )

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('th_post_888')
      expect(result.remoteUrl).toBe('https://www.threads.net/@renegade/post/CRealCode')
      expect(result.receipt?.remoteUrl).toBe('https://www.threads.net/@renegade/post/CRealCode')
    }
    expect(JSON.stringify(result)).not.toContain('threads.net/t/th_post_888')
  })

  it('publishes with no URL when the permalink cannot be obtained', async () => {
    mockThreadsFlow(() => new Response('Not Found', { status: 404 }))

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('th_post_888')
      expect(result.remoteUrl).toBeUndefined()
      expect(result.receipt).toBeUndefined()
    }
  })
})

describe('LinkedInAdapter URN presence guard (SUSPECT fix)', () => {
  const adapter = new LinkedInAdapter()
  const auth: AuthContext = {
    accountId: 'acc-li-1',
    accountHandle: 'Renegade Organization',
    network: 'linkedin',
    credentials: { accessToken: 'linkedin-oauth-token' },
  }
  const variant = makeVariant({
    network: 'linkedin',
    platformSettings: { authorUrn: 'urn:li:organization:998877' },
  })

  it('returns unknown on a header-less 201 instead of published with an empty ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('', { status: 201, headers: {} }))

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.kind).toBe('remote-unknown')
      expect(result.error.remoteOutcome).toBe('unknown')
    }
    expect(JSON.stringify(result)).not.toContain('feed/update/')
  })

  it('still publishes with the real URN when the header is present', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:share:123456' } }),
      )

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('urn:li:share:123456')
      expect(result.remoteUrl).toContain('urn%3Ali%3Ashare%3A123456')
    }
  })
})

describe('PinterestAdapter receipt honesty (RC4-07 fix)', () => {
  const adapter = new PinterestAdapter()
  const auth: AuthContext = {
    accountId: 'acc-pin',
    accountHandle: 'Renegade Pins',
    network: 'pinterest',
    credentials: { accessToken: 'pinterest-oauth-token', boardId: 'board-123' },
  }
  const variant = makeVariant({
    network: 'pinterest',
    attachments: [{ mediaAssetId: 'img-pin', role: 'image' }],
  })

  it('returns unknown — never a pin/undefined URL — when the 2xx body has no pin ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({ title: 'A pin with no id' }),
    } as unknown as Response)

    const result = await adapter.publish(variant, auth, mockMediaResolver)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.kind).toBe('remote-unknown')
      expect(result.error.remoteOutcome).toBe('unknown')
    }
    expect(JSON.stringify(result)).not.toContain('pin/undefined')
  })

  it('settles unknown when the network fails after the create call was sent', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('socket hang up'))

    const result = await adapter.publish(variant, auth, mockMediaResolver)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.remoteOutcome).toBe('unknown')
    }
  })

  it('still publishes with the real pin ID and its canonical URL', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: new Headers(),
      json: async () => ({ id: '987654321', title: 'Real pin' }),
    } as unknown as Response)

    const result = await adapter.publish(variant, auth, mockMediaResolver)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('987654321')
      expect(result.remoteUrl).toBe('https://www.pinterest.com/pin/987654321/')
      expect(result.receipt?.remotePostId).toBe('987654321')
    }
  })
})

describe('XAdapter receipt honesty (RC4-07 fix)', () => {
  const adapter = new XAdapter()
  const auth: AuthContext = {
    accountId: 'acc-x',
    accountHandle: '@renegade',
    network: 'x',
    credentials: { accessToken: 'x-oauth-token' },
  }
  const variant = makeVariant({ network: 'x' })

  it('returns unknown — never a crash or an invented ID — when the 2xx body has no tweet ID', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: {} }),
    } as unknown as Response)

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.kind).toBe('remote-unknown')
      expect(result.error.remoteOutcome).toBe('unknown')
    }
    expect(JSON.stringify(result)).not.toContain('web/status/undefined')
  })

  it('settles unknown when the network fails after the tweet POST was sent', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('connection reset'))

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.remoteOutcome).toBe('unknown')
    }
  })

  it('still publishes with the real tweet ID and its canonical URL', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ data: { id: '1720000000000000000', text: 'hi' } }),
    } as unknown as Response)

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('1720000000000000000')
      expect(result.remoteUrl).toBe('https://x.com/i/web/status/1720000000000000000')
    }
  })
})

describe('TelegramAdapter receipt honesty (RC4-07 fix)', () => {
  const adapter = new TelegramAdapter()
  const auth: AuthContext = {
    accountId: 'acc-tg',
    accountHandle: '@renegade_bot',
    network: 'telegram',
    credentials: { botToken: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11' },
  }
  const variant = makeVariant({
    network: 'telegram',
    platformSettings: { chatId: '@renegade_broadcast' },
  })

  it('settles unknown — not a blindly retryable failure — when ok=true lacks a message_id', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { chat: { id: -1001 } } }),
    } as unknown as Response)

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.kind).toBe('remote-unknown')
      expect(result.error.remoteOutcome).toBe('unknown')
    }
  })

  it('settles unknown when the network fails after the send call was made', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('socket hang up'))

    const result = await adapter.publish(variant, auth)
    expect(result.status).toBe('unknown')
    if (result.status === 'unknown') {
      expect(result.error.remoteOutcome).toBe('unknown')
    }
  })
})
