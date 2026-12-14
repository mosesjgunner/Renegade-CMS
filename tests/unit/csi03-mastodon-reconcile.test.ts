import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return [{ address: hostname, family: 4 }]
    if (hostname === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
    return [{ address: '93.184.216.34', family: 4 }]
  }),
}))

import { MastodonAdapter } from '../../src/modules/social/adapters/mastodon'
import type { AdapterResult, AuthContext, SocialVariant } from '../../src/modules/social/contracts'

/**
 * CSI-03: Mastodon reconciliation (A08). A send whose response was
 * lost must settle from read-only provider truth — the recorded
 * provider ID, or exactly one exact-content recent status — and
 * anything ambiguous stays quarantined as unknown. Reconcile issues
 * GETs only; it never submits a post.
 */

const INSTANCE = 'https://mastodon.social'
const TEXT = 'Renegade ships CSI-03 today.'
const SCHEDULED = '2026-12-14T12:00:00.000Z'

const status = (id: string, content: string, created_at: string) => ({
  id,
  url: `${INSTANCE}/@renegade/${id}`,
  content: `<p>${content}</p>`,
  created_at,
})

function variant(patch: Partial<SocialVariant> = {}): SocialVariant {
  return {
    id: 'variant-1',
    draftId: 'draft-1',
    accountId: 'account-1',
    network: 'mastodon',
    label: 'Mastodon',
    text: TEXT,
    status: 'unknown',
    scheduledFor: SCHEDULED,
    platformSettings: { instanceUrl: INSTANCE },
    ...patch,
  } as SocialVariant
}

type Route = { match: string; status?: number; body?: unknown }
let methods: string[] = []

function stubFetch(routes: Route[]) {
  methods = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      methods.push(init?.method ?? 'GET')
      const route = routes.find((candidate) => url.includes(candidate.match))
      if (!route) throw new Error(`unexpected fetch ${url}`)
      return new Response(JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

const adapter = new MastodonAdapter()
const context: AuthContext = {
  accountId: 'account-1',
  accountHandle: 'Renegade',
  network: 'mastodon',
  credentials: { token: 'mastodon-test-token' },
}
const errorOf = (result: AdapterResult) =>
  result.status === 'published' ? undefined : result.error
const asPublished = (result: AdapterResult) => {
  if (result.status !== 'published') throw new Error(`expected published, got ${result.status}`)
  return result
}

describe('CSI-03 Mastodon reconcile', () => {
  beforeEach(() => {
    methods = []
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('settles from the recorded provider ID when its content matches exactly', async () => {
    stubFetch([
      {
        match: '/api/v1/statuses/remote-7',
        body: status('remote-7', TEXT, '2026-12-14T12:00:05.000Z'),
      },
    ])
    const result = await adapter.reconcile!(variant(), {
      ...context,
      recoveryRemoteId: 'remote-7',
    })
    expect(result.status).toBe('published')
    expect(asPublished(result).remoteId).toBe('remote-7')
    expect((asPublished(result).receipt?.rawResponse as { reconciled?: boolean })?.reconciled).toBe(
      true,
    )
    expect(methods).toEqual(['GET'])
  })

  it('stays unknown when the recorded post holds different content', async () => {
    stubFetch([
      {
        match: '/api/v1/statuses/remote-7',
        body: status('remote-7', 'Something else entirely.', '2026-12-14T12:00:05.000Z'),
      },
    ])
    const result = await adapter.reconcile!(variant(), {
      ...context,
      recoveryRemoteId: 'remote-7',
    })
    expect(result.status).toBe('unknown')
    expect(errorOf(result)?.kind).toBe('remote-unknown')
  })

  it('stays unknown when the recorded post is gone (404)', async () => {
    stubFetch([{ match: '/api/v1/statuses/remote-7', status: 404, body: { error: 'not found' } }])
    const result = await adapter.reconcile!(variant(), {
      ...context,
      recoveryRemoteId: 'remote-7',
    })
    expect(result.status).toBe('unknown')
  })

  it('corroborates exactly one exact-content recent status', async () => {
    stubFetch([
      { match: '/api/v1/accounts/verify_credentials', body: { id: 'acct-1', acct: 'renegade' } },
      {
        match: '/api/v1/accounts/acct-1/statuses',
        body: [
          status('s-1', 'Unrelated post.', '2026-12-14T11:00:00.000Z'),
          status('s-2', TEXT, '2026-12-14T12:00:03.000Z'),
        ],
      },
    ])
    const result = await adapter.reconcile!(variant(), context)
    expect(result.status).toBe('published')
    expect(asPublished(result).remoteId).toBe('s-2')
    expect(methods).toEqual(['GET', 'GET'])
  })

  it('stays unknown when two recent statuses match exactly (evergreen ambiguity)', async () => {
    stubFetch([
      { match: '/api/v1/accounts/verify_credentials', body: { id: 'acct-1', acct: 'renegade' } },
      {
        match: '/api/v1/accounts/acct-1/statuses',
        body: [
          status('s-1', TEXT, '2026-12-14T12:00:03.000Z'),
          status('s-2', TEXT, '2026-12-14T12:00:04.000Z'),
        ],
      },
    ])
    const result = await adapter.reconcile!(variant(), context)
    expect(result.status).toBe('unknown')
  })

  it('stays unknown when the only match predates the schedule window', async () => {
    stubFetch([
      { match: '/api/v1/accounts/verify_credentials', body: { id: 'acct-1', acct: 'renegade' } },
      {
        match: '/api/v1/accounts/acct-1/statuses',
        body: [status('s-1', TEXT, '2026-12-10T12:00:00.000Z')],
      },
    ])
    const result = await adapter.reconcile!(variant(), context)
    expect(result.status).toBe('unknown')
  })

  it('stays unknown when no recent status matches', async () => {
    stubFetch([
      { match: '/api/v1/accounts/verify_credentials', body: { id: 'acct-1', acct: 'renegade' } },
      {
        match: '/api/v1/accounts/acct-1/statuses',
        body: [status('s-1', 'Different words.', '2026-12-14T12:00:03.000Z')],
      },
    ])
    const result = await adapter.reconcile!(variant(), context)
    expect(result.status).toBe('unknown')
  })

  it('stays unknown without a credential and makes no request', async () => {
    stubFetch([])
    const result = await adapter.reconcile!(variant(), { ...context, credentials: {} })
    expect(result.status).toBe('unknown')
    expect(methods).toEqual([])
  })

  it('stays unknown when the provider is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      }),
    )
    const result = await adapter.reconcile!(variant(), {
      ...context,
      recoveryRemoteId: 'remote-7',
    })
    expect(result.status).toBe('unknown')
    expect(errorOf(result)?.remoteOutcome).toBe('unknown')
  })
})
