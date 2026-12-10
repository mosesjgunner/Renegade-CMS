import { describe, it, expect, afterEach, vi } from 'vitest'
import { DiscordAdapter } from '@/modules/social/adapters/discord'
import { FacebookAdapter } from '@/modules/social/adapters/facebook'
import { InstagramAdapter } from '@/modules/social/adapters/instagram'
import { ThreadsAdapter } from '@/modules/social/adapters/threads'
import { LinkedInAdapter } from '@/modules/social/adapters/linkedin'
import {
  shouldRetryProviderError,
  type AdapterResult,
  type AuthContext,
  type MediaResolver,
  type SocialVariant,
} from '@/modules/social/contracts'

// HARD-05 / F-3: socialFetch now resolves DNS through the shared
// safeFetch boundary. This VM's resolver is a fake-IP resolver
// (every public name -> 198.18.x.x, which the boundary correctly
// treats as private), so stub resolution to a public fixture
// address; the stubbed fetch below still decides each test's
// outcome. Same pattern as dist-02-core-adapters.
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
 * RC4-02 / audit A02 residue: a network exception thrown AFTER the
 * post/create request was dispatched (timeout, connection reset, fetch
 * throw — the platform may actually have posted) must be reported as
 * status 'unknown' with error kind 'remote-unknown' and remoteOutcome
 * 'unknown', matching the established Bluesky/Mastodon `sent`-flag
 * pattern, so the retry machinery never blind-resends and risks a
 * duplicate post. Failures that provably precede any post creation
 * (validation responses, media-upload pre-steps, container creation)
 * stay 'failed'.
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
    id: 'var-unk',
    accountId: 'acc-unk',
    network: 'facebook',
    text: 'Delivery unknown test post',
    attachments: [],
    status: 'publishing',
    idempotencyKey: 'idem-unk',
    ...overrides,
  }
}

function expectUnknown(result: AdapterResult) {
  expect(result.status).toBe('unknown')
  if (result.status === 'unknown') {
    expect(result.error.kind).toBe('remote-unknown')
    expect(result.error.remoteOutcome).toBe('unknown')
    // The retry gate must never treat this outcome as safe to resend.
    expect(shouldRetryProviderError(result.error)).toBe(false)
  }
}

function expectFailed(result: AdapterResult) {
  expect(result.status).toBe('failed')
  if (result.status === 'failed') {
    expect(result.error.kind).not.toBe('remote-unknown')
    expect(result.error.remoteOutcome).not.toBe('unknown')
  }
}

const networkError = () => new TypeError('fetch failed')

describe('FacebookAdapter post-send ambiguity (A02)', () => {
  const adapter = new FacebookAdapter()
  const auth: AuthContext = {
    accountId: 'page_98765',
    accountHandle: 'Renegade Page',
    network: 'facebook',
    credentials: { pageId: 'page_98765', pageToken: 'page-token-abc' },
  }
  const variant = makeVariant({
    network: 'facebook',
    platformSettings: { pageId: 'page_98765' },
  })

  it('returns unknown when the network fails after the feed post was dispatched', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(networkError())

    expectUnknown(await adapter.publish(variant, auth))
  })

  it('returns unknown when the network fails on a single published photo post (the upload IS the create)', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(networkError())

    const result = await adapter.publish(
      makeVariant({
        network: 'facebook',
        attachments: [{ mediaAssetId: 'photo-1', role: 'image' }],
        platformSettings: { pageId: 'page_98765' },
      }),
      auth,
      mockMediaResolver,
    )
    expectUnknown(result)
  })

  it('still returns failed when an album photo pre-upload fails before any post creation', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(networkError())

    const result = await adapter.publish(
      makeVariant({
        network: 'facebook',
        attachments: [
          { mediaAssetId: 'photo-1', role: 'image' },
          { mediaAssetId: 'photo-2', role: 'image' },
        ],
        platformSettings: { pageId: 'page_98765' },
      }),
      auth,
      mockMediaResolver,
    )
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('transient')
  })

  it('still returns failed on a 400 validation response from the feed endpoint', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Invalid post data' } }), {
        status: 400,
      }),
    )

    const result = await adapter.publish(variant, auth)
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('validation')
  })
})

describe('InstagramAdapter post-send ambiguity (A02)', () => {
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

  function mockInstagramFlow(publishBehaviour: 'reject' | 'ok', containerBehaviour = 'ok') {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/media_publish')) {
        if (publishBehaviour === 'reject') throw networkError()
        return new Response(JSON.stringify({ id: 'ig_media_777' }), { status: 200 })
      }
      if (url.endsWith('/media')) {
        if (containerBehaviour === 'reject') throw networkError()
        return new Response(JSON.stringify({ id: 'cont_unk_1' }), { status: 200 })
      }
      if (url.includes('fields=status_code')) {
        return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 })
      }
      if (url.includes('fields=permalink')) {
        return new Response(
          JSON.stringify({ permalink: 'https://www.instagram.com/p/CRealShortcode/' }),
          { status: 200 },
        )
      }
      return new Response('Not Found', { status: 404 })
    })
  }

  it('returns unknown when the network fails after media_publish was dispatched', async () => {
    mockInstagramFlow('reject')

    expectUnknown(await adapter.publish(variant, auth, mockMediaResolver))
  })

  it('still returns failed when container creation fails before any publish dispatch', async () => {
    mockInstagramFlow('ok', 'reject')

    const result = await adapter.publish(variant, auth, mockMediaResolver)
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('transient')
  })
})

describe('ThreadsAdapter post-send ambiguity (A02)', () => {
  const adapter = new ThreadsAdapter()
  const auth: AuthContext = {
    accountId: 'th-account-123',
    accountHandle: 'renegadethreads',
    network: 'threads',
    credentials: { threadsUserId: 'th_user_4444', accessToken: 'TH_test_token' },
  }
  const variant = makeVariant({ network: 'threads' })

  function mockThreadsFlow(publishBehaviour: 'reject' | 'ok', createBehaviour: 'reject' | 'ok') {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/threads_publish')) {
        if (publishBehaviour === 'reject') throw networkError()
        return new Response(JSON.stringify({ id: 'th_post_888' }), { status: 200 })
      }
      if (url.includes('fields=status')) {
        return new Response(JSON.stringify({ status: 'FINISHED' }), { status: 200 })
      }
      if (url.includes('fields=permalink')) {
        return new Response(
          JSON.stringify({ permalink: 'https://www.threads.net/@renegade/post/CRealCode' }),
          { status: 200 },
        )
      }
      if (url.endsWith('/threads')) {
        if (createBehaviour === 'reject') throw networkError()
        return new Response(JSON.stringify({ id: 'th_cont_1' }), { status: 200 })
      }
      return new Response('Not Found', { status: 404 })
    })
  }

  it('returns unknown when the network fails after threads_publish was dispatched', async () => {
    mockThreadsFlow('reject', 'ok')

    expectUnknown(await adapter.publish(variant, auth))
  })

  it('still returns failed when container creation fails before any publish dispatch', async () => {
    mockThreadsFlow('ok', 'reject')

    const result = await adapter.publish(variant, auth)
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('transient')
  })
})

describe('LinkedInAdapter post-send ambiguity (A02)', () => {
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

  it('returns unknown when the network fails after the posts create was dispatched', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(networkError())

    expectUnknown(await adapter.publish(variant, auth))
  })

  it('still returns failed on a 400 validation response from the posts endpoint', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'Invalid post content' }), { status: 400 }),
      )

    const result = await adapter.publish(variant, auth)
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('validation')
  })

  it('still returns failed when the image-upload pre-step fails before any post creation', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(networkError())

    const result = await adapter.publish(
      makeVariant({
        network: 'linkedin',
        attachments: [{ mediaAssetId: 'img-1', role: 'image' }],
        platformSettings: { authorUrn: 'urn:li:organization:998877' },
      }),
      auth,
      mockMediaResolver,
    )
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('transient')
  })
})

describe('DiscordAdapter post-send ambiguity (A02)', () => {
  const adapter = new DiscordAdapter()
  const webhookAuth: AuthContext = {
    accountId: 'acc-dc',
    accountHandle: 'Renegade Guild',
    network: 'discord',
    credentials: { webhookUrl: 'https://discord.com/api/webhooks/123/token_abc' },
  }
  const variant = makeVariant({ network: 'discord' })

  it('returns unknown when the network fails after the message post was dispatched', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(networkError())

    expectUnknown(await adapter.publish(variant, webhookAuth))
  })

  it('still returns failed on a 400 validation response from Discord', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers(),
      json: async () => ({ message: 'Invalid Form Body', code: 50035 }),
    } as unknown as Response)

    const result = await adapter.publish(variant, webhookAuth)
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('validation')
  })

  it('still returns failed when media resolution fails before any dispatch', async () => {
    globalThis.fetch = vi.fn()
    const failingResolver: MediaResolver = {
      resolveUrl: async () => {
        throw new Error('media store unavailable')
      },
      resolveBuffer: async () => {
        throw new Error('media store unavailable')
      },
    }

    const result = await adapter.publish(
      makeVariant({
        network: 'discord',
        attachments: [{ mediaAssetId: 'img-1', role: 'image' }],
      }),
      webhookAuth,
      failingResolver,
    )
    expectFailed(result)
    if (result.status === 'failed') expect(result.error.kind).toBe('transient')
  })
})
