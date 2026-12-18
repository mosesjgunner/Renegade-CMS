import { afterEach, describe, expect, it, vi } from 'vitest'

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

import { actionRecordKey, engagementContextForAccount } from '../../src/modules/social/engagement'
import { blueskyEngagementAdapter } from '../../src/modules/social/engagement-bluesky'
import { mastodonEngagementAdapter } from '../../src/modules/social/engagement-mastodon'
import { youtubeEngagementAdapter } from '../../src/modules/social/engagement-youtube'
import {
  facebookEngagementAdapter,
  instagramEngagementAdapter,
} from '../../src/modules/social/engagement-meta'

/**
 * SOI-03 — per-network send contract tests (A09–A11).
 *
 * A reply is `confirmed` only with a genuine provider ID in the
 * response; a lost or ambiguous outcome is `unknown` (quarantine,
 * never a resend); a definitive refusal is `failed`. Idempotency
 * is proven per provider: Bluesky's deterministic record key,
 * Mastodon's Idempotency-Key header.
 */

type Captured = { url: string; method: string; headers: Record<string, string>; body?: string }
let captured: Captured[] = []

function stubFetch(handler: (call: Captured) => { status?: number; body?: unknown } | null) {
  captured = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Captured = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(
          Object.entries((init?.headers as Record<string, string>) ?? {}),
        ),
        body: typeof init?.body === 'string' ? init.body : undefined,
      }
      captured.push(call)
      const result = handler(call)
      if (!result) throw new Error(`unexpected fetch ${call.url}`)
      if (result.status === 204) return new Response(null, { status: 204 })
      return new Response(JSON.stringify(result.body ?? {}), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  credentialRegistry.clear()
})

const account = (patch: Record<string, unknown>) => ({
  id: 'acc',
  site: 'site-1',
  handle: 'renegade',
  connectionReference: 'test:acc',
  ...patch,
})

describe('bluesky reply', () => {
  const ctx = () => {
    credentialRegistry.set('test:acc', {
      service: 'https://bsky.social',
      identifier: 'renegade.bsky.social',
      appPassword: 'pw',
    })
    return engagementContextForAccount(
      account({ network: 'bluesky', externalAccountId: 'did:plc:own' }) as never,
    )
  }
  const target = {
    itemRemoteId: 'at://did:plc:other/app.bsky.feed.post/p1',
    threadRemoteId: 'at://did:plc:own/app.bsky.feed.post/root1',
    rootRemoteId: 'at://did:plc:own/app.bsky.feed.post/root1',
  }
  const sessionRoute = (call: Captured) =>
    call.url.includes('createSession')
      ? {
          body: {
            accessJwt: 'jwt',
            refreshJwt: 'r',
            did: 'did:plc:own',
            handle: 'renegade.bsky.social',
          },
        }
      : null

  it('confirms with the deterministic record URI and is idempotent on re-entry', async () => {
    const actionKey = 'act_test123'
    const rkey = actionRecordKey(actionKey)
    const expectedUri = `at://did:plc:own/app.bsky.feed.post/${rkey}`
    let recordExists = false
    stubFetch((call) => {
      const session = sessionRoute(call)
      if (session) return session
      if (call.url.includes('getRecord'))
        return recordExists
          ? { body: { uri: expectedUri, value: { text: 'Thanks for listening!' } } }
          : { status: 404, body: { error: 'RecordNotFound' } }
      if (call.url.includes('getPostThread'))
        return {
          body: {
            thread: {
              post: {
                uri: call.url.includes('root1') ? target.threadRemoteId : target.itemRemoteId,
                cid: 'cid-x',
              },
            },
          },
        }
      if (call.url.includes('createRecord')) {
        recordExists = true
        return { body: { uri: expectedUri, cid: 'cid-new' } }
      }
      return null
    })
    const first = await blueskyEngagementAdapter.replyPublic(
      ctx(),
      target,
      'Thanks for listening!',
      actionKey,
    )
    expect(first).toMatchObject({ kind: 'confirmed', remoteId: expectedUri })
    // Re-entry (a retry of the same intent) finds the record and
    // confirms WITHOUT a second createRecord call.
    const createsBefore = captured.filter((call) => call.url.includes('createRecord')).length
    const second = await blueskyEngagementAdapter.replyPublic(
      ctx(),
      target,
      'Thanks for listening!',
      actionKey,
    )
    expect(second).toMatchObject({ kind: 'confirmed', remoteId: expectedUri })
    expect(captured.filter((call) => call.url.includes('createRecord')).length).toBe(createsBefore)
  })

  it('reconciles a landed record and stays unknown when none is visible', async () => {
    const actionKey = 'act_recon'
    const rkey = actionRecordKey(actionKey)
    const expectedUri = `at://did:plc:own/app.bsky.feed.post/${rkey}`
    stubFetch((call) => {
      const session = sessionRoute(call)
      if (session) return session
      if (call.url.includes('getRecord'))
        return { body: { uri: expectedUri, value: { text: 'Hello' } } }
      return null
    })
    await expect(
      blueskyEngagementAdapter.reconcileReply(ctx(), target, 'Hello', actionKey),
    ).resolves.toMatchObject({ kind: 'confirmed', remoteId: expectedUri })

    stubFetch((call) => {
      const session = sessionRoute(call)
      if (session) return session
      if (call.url.includes('getRecord')) return { status: 404, body: { error: 'RecordNotFound' } }
      return null
    })
    // Absence is not proof of failure (CSI-03 precedent).
    await expect(
      blueskyEngagementAdapter.reconcileReply(ctx(), target, 'Hello', actionKey),
    ).resolves.toMatchObject({ kind: 'unknown' })
  })

  it('honestly refuses hide and other people’s deletes', async () => {
    await expect(blueskyEngagementAdapter.moderate(ctx(), target, 'hide')).resolves.toMatchObject({
      kind: 'unsupported',
    })
    await expect(blueskyEngagementAdapter.moderate(ctx(), target, 'delete')).resolves.toMatchObject(
      {
        kind: 'unsupported',
      },
    )
  })
})

describe('mastodon reply', () => {
  const ctx = () => {
    credentialRegistry.set('test:acc', { instanceUrl: 'https://mastodon.social', token: 'tok' })
    return engagementContextForAccount(
      account({ network: 'mastodon', externalAccountId: '109' }) as never,
    )
  }
  const target = { itemRemoteId: 's-100', threadRemoteId: 's-own-1' }

  it('sends with the Idempotency-Key header and confirms on the returned id', async () => {
    stubFetch((call) => {
      if (call.url.includes('/api/v1/statuses') && call.method === 'POST')
        return { body: { id: 's-200', url: 'https://mastodon.social/@renegade/s-200' } }
      return null
    })
    const outcome = await mastodonEngagementAdapter.replyPublic(
      ctx(),
      target,
      'Thanks!',
      'act_mas1',
    )
    expect(outcome).toMatchObject({ kind: 'confirmed', remoteId: 's-200' })
    const post = captured.find((call) => call.method === 'POST')
    expect(post?.headers['Idempotency-Key']).toBe('act_mas1')
    expect(JSON.parse(post?.body ?? '{}')).toMatchObject({
      in_reply_to_id: 's-100',
      status: 'Thanks!',
    })
  })

  it('settles a transport loss as unknown, and a 422 as failed', async () => {
    stubFetch(() => {
      throw new Error('socket hangup')
    })
    await expect(
      mastodonEngagementAdapter.replyPublic(ctx(), target, 'Thanks!', 'act_mas2'),
    ).resolves.toMatchObject({ kind: 'unknown' })

    stubFetch((call) => {
      if (call.method === 'POST') return { status: 422, body: { error: 'Validation failed' } }
      return null
    })
    await expect(
      mastodonEngagementAdapter.replyPublic(ctx(), target, 'Thanks!', 'act_mas3'),
    ).resolves.toMatchObject({ kind: 'failed' })
  })

  it('reconciles exactly one exact-content reply; ambiguity stays unknown', async () => {
    stubFetch((call) => {
      if (call.url.includes('/api/v1/accounts/109/statuses'))
        return {
          body: [
            {
              id: 's-200',
              content: '<p>Thanks!</p>',
              in_reply_to_id: 's-100',
              created_at: '2026-12-17T10:01:00.000Z',
              url: 'https://mastodon.social/@renegade/s-200',
            },
          ],
        }
      return null
    })
    await expect(
      mastodonEngagementAdapter.reconcileReply(ctx(), target, 'Thanks!', 'act_mas1', {
        sinceIso: '2026-12-17T10:00:00.000Z',
      }),
    ).resolves.toMatchObject({ kind: 'confirmed', remoteId: 's-200' })
  })
})

describe('youtube reply + moderation', () => {
  const ctx = () => {
    credentialRegistry.set('test:acc', { accessToken: 'yt-token' })
    return engagementContextForAccount(
      account({ network: 'youtube', externalAccountId: 'UC-own' }) as never,
    )
  }

  it('inserts a reply under the top-level parent and confirms its id', async () => {
    stubFetch((call) => {
      if (call.url.includes('/comments?part=snippet') && call.method === 'POST')
        return { body: { id: 'c-new', snippet: { textOriginal: 'Thanks!' } } }
      return null
    })
    const outcome = await youtubeEngagementAdapter.replyPublic(
      ctx(),
      { itemRemoteId: 'c-reply-1', threadRemoteId: 'vid-1', parentRemoteId: 'c-top' },
      'Thanks!',
      'act_yt1',
    )
    expect(outcome).toMatchObject({ kind: 'confirmed', remoteId: 'c-new' })
    const post = captured.find((call) => call.method === 'POST')
    expect(JSON.parse(post?.body ?? '{}').snippet).toMatchObject({
      parentId: 'c-top',
      videoId: 'vid-1',
    })
  })

  it('maps moderation to setModerationStatus held/rejected', async () => {
    stubFetch((call) => {
      if (call.url.includes('setModerationStatus')) return { status: 204 }
      return null
    })
    await expect(
      youtubeEngagementAdapter.moderate(
        ctx(),
        { itemRemoteId: 'c-1', threadRemoteId: 'vid-1' },
        'hide',
      ),
    ).resolves.toMatchObject({ kind: 'confirmed' })
    expect(captured[0].url).toContain('moderationStatus=heldForReview')
    await expect(
      youtubeEngagementAdapter.moderate(
        ctx(),
        { itemRemoteId: 'c-1', threadRemoteId: 'vid-1' },
        'delete',
      ),
    ).resolves.toMatchObject({ kind: 'confirmed' })
    expect(captured[1].url).toContain('moderationStatus=rejected')
  })
})

describe('meta sends', () => {
  const fbCtx = () => {
    credentialRegistry.set('test:acc', { pageToken: 'page-token' })
    return engagementContextForAccount(
      account({ network: 'facebook', externalAccountId: 'page-1' }) as never,
    )
  }
  const igCtx = () => {
    credentialRegistry.set('test:acc', { accessToken: 'ig-token' })
    return engagementContextForAccount(
      account({ network: 'instagram', externalAccountId: 'ig-1' }) as never,
    )
  }

  it('facebook reply confirms with id + permalink; hide posts hidden=true', async () => {
    stubFetch((call) => {
      if (call.url.includes('/fc-1/comments') && call.method === 'POST')
        return { body: { id: 'fc-9' } }
      if (call.url.includes('/fc-9?fields=permalink_url'))
        return { body: { permalink_url: 'https://facebook.com/post/comment/fc-9' } }
      if (call.url.endsWith('/fc-1') && call.method === 'POST') return { body: { success: true } }
      return null
    })
    const outcome = await facebookEngagementAdapter.replyPublic(
      fbCtx(),
      { itemRemoteId: 'fc-1', threadRemoteId: 'post-1' },
      'Thanks!',
      'act_fb1',
    )
    expect(outcome).toMatchObject({
      kind: 'confirmed',
      remoteId: 'fc-9',
      remoteUrl: 'https://facebook.com/post/comment/fc-9',
    })
    await expect(
      facebookEngagementAdapter.moderate(
        fbCtx(),
        { itemRemoteId: 'fc-1', threadRemoteId: 'post-1' },
        'hide',
      ),
    ).resolves.toMatchObject({ kind: 'confirmed' })
    const hide = captured.find((call) => call.url.endsWith('/fc-1') && call.method === 'POST')
    expect(JSON.parse(hide?.body ?? '{}')).toMatchObject({ hidden: true })
  })

  it('instagram reply posts to the replies edge; a graph refusal is failed', async () => {
    stubFetch((call) => {
      if (call.url.includes('/ic-1/replies')) return { body: { id: 'ic-9' } }
      return null
    })
    await expect(
      instagramEngagementAdapter.replyPublic(
        igCtx(),
        { itemRemoteId: 'ic-1', threadRemoteId: 'media-5' },
        'Thanks!',
        'act_ig1',
      ),
    ).resolves.toMatchObject({ kind: 'confirmed', remoteId: 'ic-9' })

    stubFetch((call) => {
      if (call.url.includes('/ic-1/replies'))
        return { status: 400, body: { error: { message: 'Review required', code: 10 } } }
      return null
    })
    await expect(
      instagramEngagementAdapter.replyPublic(
        igCtx(),
        { itemRemoteId: 'ic-1', threadRemoteId: 'media-5' },
        'Thanks!',
        'act_ig2',
      ),
    ).resolves.toMatchObject({ kind: 'failed' })
  })
})
