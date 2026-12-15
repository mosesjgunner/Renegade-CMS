import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  blueskyAdapter,
  getProviderCapabilityTruth,
  socialProviderFor,
  type SocialConnectionEvidence,
} from '../../src/modules/social/provider-runtime'
import { ADAPTER_REGISTRY } from '../../src/modules/social/worker'
import type { AuthContext, SocialVariant } from '../../src/modules/social/contracts'

/**
 * CSI-03 (owner scope update, 2026-12-14): the resolver no longer
 * routes the coded networks to manual handoff unconditionally. A
 * connection that has earned it — CSI-03-verified health plus
 * resolvable credentials — is attempted live through its adapter;
 * every other connection keeps the honest handoff posture, and a
 * provider rejection at send time surfaces as a reconnect-required
 * failure the executor degrades back to handoff.
 */

const PROMOTED = ['x', 'threads', 'facebook', 'instagram', 'linkedin', 'tiktok'] as const
const verified: SocialConnectionEvidence = {
  credentialHealth: 'healthy',
  credentialsResolved: true,
}

function variant(network: string, text = 'Renegade ships the resolver fix.'): SocialVariant {
  return {
    id: 'variant-1',
    draftId: 'draft-1',
    accountId: 'account-1',
    network,
    label: network,
    text,
    status: 'scheduled',
    attachments: [],
    idempotencyKey: `key-${network}`,
  } as unknown as SocialVariant
}

function context(network: string, credentials: Record<string, string>): AuthContext {
  return {
    accountId: 'account-1',
    accountHandle: 'Renegade',
    network: network as never,
    credentials,
  }
}

type RecordedCall = { url: string; method: string; body?: string }
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stubFetch(handler: (call: RecordedCall) => Response) {
  const calls: RecordedCall[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
      }
      calls.push(call)
      return handler(call)
    }),
  )
  return calls
}

describe('CSI-03 resolver promotion — who goes live', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  for (const network of PROMOTED) {
    it(`${network}: no connection evidence keeps the declared manual handoff`, () => {
      const provider = socialProviderFor(network)
      expect(provider.mode).toBe('manual-handoff')
      expect(provider.publish).toBeUndefined()
    })

    it(`${network}: an unverified connection keeps manual handoff`, () => {
      const provider = socialProviderFor(network, {
        credentialHealth: 'unverified',
        credentialsResolved: true,
      })
      expect(provider.mode).toBe('manual-handoff')
    })

    it(`${network}: verified health without resolvable credentials keeps manual handoff`, () => {
      const provider = socialProviderFor(network, {
        credentialHealth: 'healthy',
        credentialsResolved: false,
      })
      expect(provider.mode).toBe('manual-handoff')
    })

    it(`${network}: a verified, resolvable connection promotes to the coded adapter`, () => {
      const provider = socialProviderFor(network, verified)
      expect(provider).toBe(ADAPTER_REGISTRY[network])
      expect(provider.mode).toBe('live')
      expect(typeof provider.publish).toBe('function')
    })
  }

  it('bluesky always resolves to the runtime adapter production uses', () => {
    expect(socialProviderFor('bluesky')).toBe(blueskyAdapter)
    expect(socialProviderFor('bluesky', verified)).toBe(blueskyAdapter)
  })

  it('mastodon resolves to its registry adapter with or without evidence', () => {
    expect(socialProviderFor('mastodon')).toBe(ADAPTER_REGISTRY.mastodon)
    expect(socialProviderFor('mastodon', verified)).toBe(ADAPTER_REGISTRY.mastodon)
  })

  it('activitypub never promotes, even with evidence', () => {
    expect(socialProviderFor('activitypub', verified).mode).toBe('unavailable')
  })

  it('youtube stays behind its installation gate even for a verified connection', () => {
    expect(socialProviderFor('youtube', verified).mode).toBe('manual-handoff')
  })

  it('capability truth follows the same evidence', () => {
    expect(getProviderCapabilityTruth('x').mode).toBe('manual-handoff')
    expect(getProviderCapabilityTruth('x', undefined, verified).mode).toBe('live')
    expect(
      getProviderCapabilityTruth('facebook', undefined, {
        credentialHealth: 'revoked',
        credentialsResolved: true,
      }).mode,
    ).toBe('manual-handoff')
  })
})

describe('CSI-03 resolver promotion — live delivery through the adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('x: a verified connection produces a real delivery attempt and a receipt', async () => {
    const calls = stubFetch(() => json({ data: { id: '1900000000000000001', text: 'ok' } }, 201))
    const provider = socialProviderFor('x', verified)
    const result = await provider.publish!(
      variant('x'),
      context('x', { accessToken: 'x-test-token' }),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.twitter.com/2/tweets')
    expect(calls[0].method).toBe('POST')
    expect(JSON.parse(calls[0].body ?? '{}').text).toBe('Renegade ships the resolver fix.')
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('1900000000000000001')
      expect(result.receipt?.remotePostId).toBe('1900000000000000001')
      expect(result.remoteUrl).toBe('https://x.com/i/web/status/1900000000000000001')
    }
  })

  it('facebook: a verified connection produces a real delivery attempt and a receipt', async () => {
    const calls = stubFetch(() => json({ id: 'page-1_555' }))
    const provider = socialProviderFor('facebook', verified)
    const result = await provider.publish!(
      variant('facebook'),
      context('facebook', { pageToken: 'fb-test-token', pageId: 'page-1' }),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://graph.facebook.com/v20.0/page-1/feed')
    expect(calls[0].method).toBe('POST')
    expect(JSON.parse(calls[0].body ?? '{}').message).toBe('Renegade ships the resolver fix.')
    expect(result.status).toBe('published')
    if (result.status === 'published') {
      expect(result.remoteId).toBe('page-1_555')
      expect(result.remoteUrl).toBe('https://www.facebook.com/page-1_555')
    }
  })

  it('x: a provider 401 at send time is a reconnect-required failure, never a receipt', async () => {
    stubFetch(() => json({ detail: 'Unauthorized' }, 401))
    const provider = socialProviderFor('x', verified)
    const result = await provider.publish!(
      variant('x'),
      context('x', { accessToken: 'x-stale-token' }),
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.error.kind).toBe('reconnect-required')
  })

  it('facebook: a provider 403 at send time is a reconnect-required failure, never a receipt', async () => {
    stubFetch(() => json({ error: { message: 'Invalid OAuth access token.' } }, 403))
    const provider = socialProviderFor('facebook', verified)
    const result = await provider.publish!(
      variant('facebook'),
      context('facebook', { pageToken: 'fb-stale-token', pageId: 'page-1' }),
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.error.kind).toBe('reconnect-required')
  })
})
