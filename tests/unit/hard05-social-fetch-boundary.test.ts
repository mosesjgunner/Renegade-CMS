import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { socialFetch } from '../../src/modules/social/dispatch-boundary'

/**
 * HARD-05 / F-3 (P3): socialFetch used to be a raw fetch guarded only
 * by validateOutboundUrl, which checks the literal hostname string
 * and never resolves DNS — a public hostname resolving to a private
 * address passed, and the fetch followed the system's own resolution
 * (a DNS-rebinding window). socialFetch now delegates to safeFetch:
 * the destination is resolved and every address checked before the
 * request, and the connection is pinned to the checked addresses.
 *
 * Against the old implementation the rebinding test below completes
 * successfully (the string check passes the public hostname and the
 * stubbed fetch returns 200), so it fails pre-fix.
 */

const publicResolve = async () => [{ address: '93.184.216.34' }]

// The pre-fix socialFetch called the global fetch directly; stubbing
// it keeps the pre-fix failure mode deterministic (a 200 the old code
// would happily return) and guarantees no live network in this file.
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HARD-05 F-3 socialFetch safeFetch delegation', () => {
  it('refuses a base URL whose host resolves to a private address, before any request', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    await expect(
      socialFetch(
        'https://mastodon.example.test/api/v1/statuses',
        { method: 'POST' },
        {
          resolve: async () => [{ address: '192.168.1.20' }],
          fetcher: fetcher as unknown as typeof fetch,
        },
      ),
    ).rejects.toThrow(/private destination/)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses the cloud metadata address as a base URL before any request', async () => {
    // The social boundary's own string guard already names the
    // metadata endpoint; safeFetch would refuse it too. Either way it
    // must be refused pre-request (this is a contract check, not the
    // pre-fix discriminator — the rebinding test above is).
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }))
    // socialFetch asserts the endpoint synchronously (as it did
    // pre-fix), so the call is wrapped to observe it as a rejection.
    await expect(
      (async () =>
        socialFetch(
          'https://169.254.169.254/latest/meta-data',
          {},
          {
            resolve: publicResolve,
            fetcher: fetcher as unknown as typeof fetch,
          },
        ))(),
    ).rejects.toThrow(/SSRF Blocked|private destination/)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('still dispatches to a public destination and returns the response untouched', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'status-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const response = await socialFetch(
      'https://mastodon.example.test/api/v1/statuses',
      { method: 'POST', headers: { authorization: 'Bearer token' }, body: '{}' },
      { resolve: publicResolve, fetcher: fetcher as unknown as typeof fetch },
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ id: 'status-1' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetcher.mock.calls[0] as unknown as [URL, RequestInit]
    expect(String(calledUrl)).toBe('https://mastodon.example.test/api/v1/statuses')
    expect(calledInit.method).toBe('POST')
  })

  it('keeps redirect refusal: a redirect response is an error, never followed', async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://mastodon.example.test/elsewhere' },
        }),
    )
    await expect(
      socialFetch(
        'https://mastodon.example.test/api/v1/statuses',
        {},
        {
          resolve: publicResolve,
          fetcher: fetcher as unknown as typeof fetch,
        },
      ),
    ).rejects.toThrow(/redirect is not allowed/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
