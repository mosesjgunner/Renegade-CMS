import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publicSiteForHostInRequest } from '@/modules/public/site-scope'

/**
 * V1-PERF-05 — FIX-shaped tests for the new request-keyed in-flight
 * dedupe entry point `publicSiteForHostInRequest(payload, host, req?)`
 * (PERF-00 §5 part 2, mirroring the RC2-H-07 grant dedupe in
 * operator-grants.ts). These tests are RED against the pre-fix tree
 * (the export does not exist yet) and must pass after the fix.
 *
 * Semantics pinned (RC2-H-07 invariants):
 * - Concurrent calls with the same (req, host) share ONE in-flight
 *   resolution — the underlying payload calls run once.
 * - Sequential calls resolve FRESH: the entry is evicted on settle, so
 *   a mid-request change is honored by the next evaluation.
 * - A different req object or a different host NEVER shares.
 * - Without a req, behaviour is exactly today's `publicSiteForHost`.
 *
 * Counting note: the resolution counter is the `sites` find on the
 * fallback branch (one per uncached execution post PERF-04).
 * `findGlobal` (site-settings) is asserted only where the dedupe
 * guarantees the inner resolver ran exactly once, because
 * `resolveSiteSettings` carries its own React `cache()` whose test-env
 * behaviour is not what these tests pin.
 */

type SiteDoc = { id: string; slug: string }

function fakePayload(activeSites: SiteDoc[]) {
  const find = vi.fn(async (args: Record<string, unknown>) => {
    const where = (args.where ?? {}) as Record<string, { equals?: string }>
    const docs = where.slug?.equals === 'analytics-e2e' ? [] : activeSites
    const limit = typeof args.limit === 'number' ? args.limit : undefined
    const capped = limit !== undefined ? docs.slice(0, limit) : docs
    return { docs: capped, totalDocs: docs.length }
  })
  const findGlobal = vi.fn(async () => ({
    canonicalOrigin: 'https://canonical.example.com',
    canonicalOriginsBySite: {} as Record<string, string>,
  }))
  const payload = { findGlobal, find }
  return { payload: payload as never, find, findGlobal }
}

const oneSite = [{ id: 'only-site', slug: 'only' }]

describe('PERF-05 fix: publicSiteForHostInRequest in-flight dedupe', () => {
  beforeEach(() => {
    delete process.env.LOCAL_E2E_TEST_MODE
  })
  afterEach(() => {
    delete process.env.LOCAL_E2E_TEST_MODE
  })

  it('concurrent same-(req, host) calls share one underlying resolution', async () => {
    const { payload, find, findGlobal } = fakePayload(oneSite)
    const req = {}
    const [first, second] = await Promise.all([
      publicSiteForHostInRequest(payload, 'localhost:3000', req),
      publicSiteForHostInRequest(payload, 'localhost:3000', req),
    ])
    expect(first).toBe('only-site')
    expect(second).toBe('only-site')
    expect(find).toHaveBeenCalledTimes(1)
    expect(findGlobal).toHaveBeenCalledTimes(1)
  })

  it('sequential same-(req, host) calls resolve fresh (evict on settle)', async () => {
    const { payload, find } = fakePayload(oneSite)
    const req = {}
    expect(await publicSiteForHostInRequest(payload, 'localhost:3000', req)).toBe('only-site')
    expect(await publicSiteForHostInRequest(payload, 'localhost:3000', req)).toBe('only-site')
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('a mid-request change is honored by the next sequential evaluation', async () => {
    const sites: SiteDoc[] = [{ id: 'first-site', slug: 'first' }]
    const { payload, find } = fakePayload(sites)
    const req = {}
    expect(await publicSiteForHostInRequest(payload, 'localhost:3000', req)).toBe('first-site')
    // Mutate the fixture mid-request: the first site is replaced.
    sites.splice(0, sites.length, { id: 'second-site', slug: 'second' })
    expect(await publicSiteForHostInRequest(payload, 'localhost:3000', req)).toBe('second-site')
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('different host under the same req never shares', async () => {
    const { payload, find } = fakePayload(oneSite)
    const req = {}
    const [a, b] = await Promise.all([
      publicSiteForHostInRequest(payload, 'localhost:3000', req),
      publicSiteForHostInRequest(payload, 'canonical.example.com', req),
    ])
    expect(a).toBe('only-site')
    expect(b).toBe('only-site')
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('different req objects never share, even for the same host', async () => {
    const { payload, find } = fakePayload(oneSite)
    const [a, b] = await Promise.all([
      publicSiteForHostInRequest(payload, 'localhost:3000', {}),
      publicSiteForHostInRequest(payload, 'localhost:3000', {}),
    ])
    expect(a).toBe('only-site')
    expect(b).toBe('only-site')
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('without a req it behaves exactly like publicSiteForHost today', async () => {
    const { payload, find } = fakePayload(oneSite)
    expect(await publicSiteForHostInRequest(payload, 'localhost:3000')).toBe('only-site')
    expect(await publicSiteForHostInRequest(payload, 'localhost:3000')).toBe('only-site')
    // No dedupe key, no sharing guarantee pinned beyond parity of the
    // returned id; each call must still resolve the same site.
    expect(find.mock.calls.length).toBeGreaterThanOrEqual(1)
  })

  it('host normalization: concurrent calls differing only in host case share', async () => {
    const { payload, find } = fakePayload(oneSite)
    const req = {}
    const [a, b] = await Promise.all([
      publicSiteForHostInRequest(payload, 'LOCALHOST:3000', req),
      publicSiteForHostInRequest(payload, 'localhost:3000', req),
    ])
    expect(a).toBe('only-site')
    expect(b).toBe('only-site')
    expect(find).toHaveBeenCalledTimes(1)
  })
})
