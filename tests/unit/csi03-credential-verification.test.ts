import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  credentialHealthForVerification,
  verifySocialCredentials,
} from '../../src/modules/social/credential-verification'
import type { SocialNetwork } from '../../src/modules/social/contracts'

/**
 * CSI-03: connection health is earned. Every network's credentials
 * are proven against the provider's identity endpoint before a
 * connection may be called healthy; refusal, unreachability and
 * missing routes all land in honest non-healthy outcomes, and no
 * outcome ever echoes credential material.
 *
 * The fetch boundary is stubbed at the same seam the HARD-05 suite
 * uses (injected resolver + fetcher), so no test touches a network.
 */

const publicResolve = async () => [{ address: '93.184.216.34' }]

type RecordedCall = { url: string; method: string; authorization: string | null; body?: string }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function stubFetcher(handler: (call: RecordedCall) => Response | Promise<Response>) {
  const calls: RecordedCall[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const call: RecordedCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization'),
      body: typeof init?.body === 'string' ? init.body : undefined,
    }
    calls.push(call)
    return handler(call)
  })
  return { calls, deps: { resolve: publicResolve, fetcher: fetcher as unknown as typeof fetch } }
}

const bearerCases: Array<{
  network: SocialNetwork
  credentials: Record<string, string>
  url: string
  authScheme: 'Bearer' | 'Bot'
  identity: unknown
  providerAccountId: string
  providerHandle: string
}> = [
  {
    network: 'mastodon',
    credentials: { token: 'mastodon-token' },
    url: 'https://mastodon.social/api/v1/accounts/verify_credentials',
    authScheme: 'Bearer',
    identity: { id: '14715', username: 'renegade', acct: 'renegade' },
    providerAccountId: '14715',
    providerHandle: 'renegade',
  },
  {
    network: 'discord',
    credentials: { botToken: 'discord-token' },
    url: 'https://discord.com/api/v10/users/@me',
    authScheme: 'Bot',
    identity: { id: '80351110224678912', username: 'renegade-bot' },
    providerAccountId: '80351110224678912',
    providerHandle: 'renegade-bot',
  },
  {
    network: 'pinterest',
    credentials: { accessToken: 'pin-token' },
    url: 'https://api.pinterest.com/v5/user_account',
    authScheme: 'Bearer',
    identity: { id: 'pin-1', username: 'renegadeparty' },
    providerAccountId: 'pin-1',
    providerHandle: 'renegadeparty',
  },
  {
    network: 'facebook',
    credentials: { pageToken: 'page-token' },
    url: 'https://graph.facebook.com/v20.0/me?fields=id,name',
    authScheme: 'Bearer',
    identity: { id: 'page-1', name: 'Renegade Party' },
    providerAccountId: 'page-1',
    providerHandle: 'Renegade Party',
  },
  {
    network: 'threads',
    credentials: { accessToken: 'threads-token' },
    url: 'https://graph.threads.net/v1.0/me?fields=id,username',
    authScheme: 'Bearer',
    identity: { id: 'threads-1', username: 'renegade.party' },
    providerAccountId: 'threads-1',
    providerHandle: 'renegade.party',
  },
  {
    network: 'linkedin',
    credentials: { accessToken: 'linkedin-token' },
    url: 'https://api.linkedin.com/v2/userinfo',
    authScheme: 'Bearer',
    identity: { sub: 'li-1', name: 'Renegade Operator' },
    providerAccountId: 'li-1',
    providerHandle: 'Renegade Operator',
  },
  {
    network: 'x',
    credentials: { accessToken: 'x-token' },
    url: 'https://api.twitter.com/2/users/me',
    authScheme: 'Bearer',
    identity: { data: { id: 'x-1', username: 'renegadecms', name: 'Renegade' } },
    providerAccountId: 'x-1',
    providerHandle: 'renegadecms',
  },
]

describe('CSI-03 credential verification — bearer identity endpoints', () => {
  for (const testCase of bearerCases) {
    it(`${testCase.network}: verified when the provider confirms the identity`, async () => {
      const { calls, deps } = stubFetcher(() => json(testCase.identity))
      const result = await verifySocialCredentials(testCase.network, testCase.credentials, deps)
      expect(result.outcome).toBe('verified')
      expect(result.providerAccountId).toBe(testCase.providerAccountId)
      expect(result.providerHandle).toBe(testCase.providerHandle)
      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe(testCase.url)
      expect(calls[0].method).toBe('GET')
      const sentToken = Object.values(testCase.credentials)[0]
      expect(calls[0].authorization).toBe(`${testCase.authScheme} ${sentToken}`)
    })

    it(`${testCase.network}: rejected credentials are refused, never healthy`, async () => {
      const { deps } = stubFetcher(() => json({ error: 'unauthorized' }, 401))
      const result = await verifySocialCredentials(testCase.network, testCase.credentials, deps)
      expect(result.outcome).toBe('rejected')
      expect(credentialHealthForVerification(result)).toBe('revoked')
    })

    it(`${testCase.network}: an unreachable provider is unverifiable, not rejected or healthy`, async () => {
      const { deps } = stubFetcher(() => {
        throw new Error('socket hang up')
      })
      const result = await verifySocialCredentials(testCase.network, testCase.credentials, deps)
      expect(result.outcome).toBe('unverifiable')
      expect(credentialHealthForVerification(result)).toBe('unverified')
    })

    it(`${testCase.network}: a provider 500 is unverifiable`, async () => {
      const { deps } = stubFetcher(() => json({ error: 'boom' }, 500))
      const result = await verifySocialCredentials(testCase.network, testCase.credentials, deps)
      expect(result.outcome).toBe('unverifiable')
    })

    it(`${testCase.network}: missing credentials are not-configured and no request is made`, async () => {
      const { calls, deps } = stubFetcher(() => json(testCase.identity))
      const result = await verifySocialCredentials(testCase.network, {}, deps)
      expect(result.outcome).toBe('not-configured')
      expect(calls).toHaveLength(0)
    })
  }
})

describe('CSI-03 credential verification — provider-specific shapes', () => {
  it('bluesky: creates a session against the configured service and returns the DID', async () => {
    const { calls, deps } = stubFetcher(() =>
      json({ did: 'did:plc:abc123', handle: 'op.bsky.social', accessJwt: 'jwt' }),
    )
    const result = await verifySocialCredentials(
      'bluesky',
      { identifier: 'op.bsky.social', appPassword: 'pw-123' },
      deps,
    )
    expect(result.outcome).toBe('verified')
    expect(result.providerAccountId).toBe('did:plc:abc123')
    expect(result.providerHandle).toBe('op.bsky.social')
    expect(calls[0].url).toBe('https://bsky.social/xrpc/com.atproto.server.createSession')
    expect(calls[0].method).toBe('POST')
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({
      identifier: 'op.bsky.social',
      password: 'pw-123',
    })
  })

  it('bluesky: a refused session is a rejection', async () => {
    const { deps } = stubFetcher(() => json({ error: 'AuthenticationRequired' }, 401))
    const result = await verifySocialCredentials(
      'bluesky',
      { identifier: 'op.bsky.social', appPassword: 'wrong' },
      deps,
    )
    expect(result.outcome).toBe('rejected')
  })

  it('mastodon: verifies against the credential’s own instance', async () => {
    const { calls, deps } = stubFetcher(() => json({ id: '9', acct: 'op@fosstodon.org' }))
    const result = await verifySocialCredentials(
      'mastodon',
      { token: 't', instanceUrl: 'https://fosstodon.org/' },
      deps,
    )
    expect(result.outcome).toBe('verified')
    expect(calls[0].url).toBe('https://fosstodon.org/api/v1/accounts/verify_credentials')
  })

  it('instagram: verifies the stored IG account directly when its id is known', async () => {
    const { calls, deps } = stubFetcher(() => json({ id: 'ig-1', username: 'renegade.party' }))
    const result = await verifySocialCredentials(
      'instagram',
      { accessToken: 'ig-token', igUserId: 'ig-1' },
      deps,
    )
    expect(result.outcome).toBe('verified')
    expect(calls[0].url).toBe('https://graph.facebook.com/v20.0/ig-1?fields=id,username')
  })

  it('telegram: getMe confirms the bot identity', async () => {
    const { calls, deps } = stubFetcher(() =>
      json({ ok: true, result: { id: 123456, username: 'renegade_bot', is_bot: true } }),
    )
    const result = await verifySocialCredentials('telegram', { botToken: '123:abc' }, deps)
    expect(result.outcome).toBe('verified')
    expect(result.providerAccountId).toBe('123456')
    expect(result.providerHandle).toBe('renegade_bot')
    expect(calls[0].url).toBe('https://api.telegram.org/bot123:abc/getMe')
    // The token rides in the request path by API design; it must never
    // leak into the recorded outcome.
    expect(JSON.stringify(result)).not.toContain('123:abc')
  })

  it('telegram: an unknown bot token is a rejection', async () => {
    const { deps } = stubFetcher(() => json({ ok: false, description: 'Unauthorized' }, 401))
    const result = await verifySocialCredentials('telegram', { botToken: 'bad' }, deps)
    expect(result.outcome).toBe('rejected')
  })

  it('tiktok: verifies via the user info endpoint', async () => {
    const { deps } = stubFetcher(() =>
      json({
        data: { user: { open_id: 'tt-1', username: 'renegadeparty', display_name: 'Renegade' } },
        error: { code: 'ok' },
      }),
    )
    const result = await verifySocialCredentials('tiktok', { accessToken: 'tt-token' }, deps)
    expect(result.outcome).toBe('verified')
    expect(result.providerAccountId).toBe('tt-1')
  })

  it('tiktok: a token failure inside an HTTP 200 body is a rejection', async () => {
    const { deps } = stubFetcher(() =>
      json({ data: {}, error: { code: 'access_token_invalid', message: 'Invalid access token.' } }),
    )
    const result = await verifySocialCredentials('tiktok', { accessToken: 'stale' }, deps)
    expect(result.outcome).toBe('rejected')
  })

  it('activitypub: no remote credential exists, so the state is plainly unverified', async () => {
    const { calls, deps } = stubFetcher(() => json({}))
    const result = await verifySocialCredentials('activitypub', { token: 'anything' }, deps)
    expect(result.outcome).toBe('unverifiable')
    expect(result.route).toBeNull()
    expect(result.reason).toMatch(/local actors/)
    expect(calls).toHaveLength(0)
  })

  it('manual: nothing to verify', async () => {
    const { calls, deps } = stubFetcher(() => json({}))
    const result = await verifySocialCredentials('manual', {}, deps)
    expect(result.outcome).toBe('not-configured')
    expect(calls).toHaveLength(0)
  })
})

describe('CSI-03 credential verification — YouTube (OAuth refresh + channel)', () => {
  const channelId = `UC${'a'.repeat(22)}`
  const envKeys = [
    'CREATOR_YOUTUBE_AUTHORIZED',
    'CREATOR_YOUTUBE_CLIENT_ID',
    'CREATOR_YOUTUBE_CLIENT_SECRET',
    'CREATOR_YOUTUBE_ALLOWED_CHANNELS',
    'CREATOR_YOUTUBE_REDIRECT_URI',
    'RENEGADE_ENCRYPTION_KEY',
  ] as const
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of envKeys) saved[key] = process.env[key]
    process.env.CREATOR_YOUTUBE_AUTHORIZED = 'true'
    process.env.CREATOR_YOUTUBE_CLIENT_ID = 'client-id'
    process.env.CREATOR_YOUTUBE_CLIENT_SECRET = 'client-secret'
    process.env.CREATOR_YOUTUBE_ALLOWED_CHANNELS = channelId
    process.env.CREATOR_YOUTUBE_REDIRECT_URI =
      'https://example.test/api/creator-studio/external-video/callback'
    process.env.RENEGADE_ENCRYPTION_KEY = 'a'.repeat(64)
  })

  afterEach(() => {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  it('verified: refresh grant succeeds and the owned channel answers', async () => {
    const accessToken = 'ya29.test'
    const { calls, deps } = stubFetcher((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token')
        return json({ access_token: accessToken })
      if (call.url.startsWith('https://www.googleapis.com/youtube/v3/channels'))
        return json({ items: [{ id: channelId, snippet: { title: 'Renegade Channel' } }] })
      throw new Error(`unexpected ${call.url}`)
    })
    const result = await verifySocialCredentials('youtube', { refreshToken: 'rt-1' }, deps)
    expect(result.outcome).toBe('verified')
    expect(result.providerAccountId).toBe(channelId)
    expect(result.providerHandle).toBe('Renegade Channel')
    expect(calls).toHaveLength(2)
    expect(calls[1].authorization).toBe(`Bearer ${accessToken}`)
  })

  it('rejected: Google refuses the refresh grant as invalid', async () => {
    const { deps } = stubFetcher(() => json({ error: 'invalid_grant' }, 400))
    const result = await verifySocialCredentials('youtube', { refreshToken: 'revoked-rt' }, deps)
    expect(result.outcome).toBe('rejected')
  })

  it('not-configured: no refresh token was supplied', async () => {
    const { calls, deps } = stubFetcher(() => json({}))
    const result = await verifySocialCredentials('youtube', { accessToken: 'ya29.only' }, deps)
    expect(result.outcome).toBe('not-configured')
    expect(calls).toHaveLength(0)
  })

  it('unverifiable: the installation has no Google OAuth configuration', async () => {
    delete process.env.CREATOR_YOUTUBE_CLIENT_ID
    const { calls, deps } = stubFetcher(() => json({}))
    const result = await verifySocialCredentials('youtube', { refreshToken: 'rt-1' }, deps)
    expect(result.outcome).toBe('unverifiable')
    expect(result.reason).toMatch(/no Google OAuth configuration/)
    expect(calls).toHaveLength(0)
  })
})

describe('CSI-03 credential verification — health mapping', () => {
  it('maps every outcome to its honest stored health', () => {
    expect(credentialHealthForVerification({ outcome: 'verified', route: 'r' })).toBe('healthy')
    expect(credentialHealthForVerification({ outcome: 'rejected', route: 'r' })).toBe('revoked')
    expect(credentialHealthForVerification({ outcome: 'unverifiable', route: 'r' })).toBe(
      'unverified',
    )
    expect(credentialHealthForVerification({ outcome: 'not-configured', route: 'r' })).toBe(
      'not-configured',
    )
  })
})
