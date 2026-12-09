import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * V1-PERF-05 characterization tests — PARITY-shaped.
 *
 * These pin the observable behaviour of the CURRENT
 * `publicSiteForHost(payload, host)` signature (the React `cache()`
 * render-path export) on the branches the PERF-05 dedupe fix touches.
 * They must pass UNCHANGED before and after the fix: the fix adds a
 * separate request-keyed in-flight dedupe entry point for the access
 * path and must not change what this export returns for any branch.
 * (The full 7-branch matrix lives in
 * tests/unit/perf04-public-site-for-host.test.ts; this file re-pins the
 * three branches the dedupe wrapper delegates to, using the same
 * fake-payload pattern — a FRESH payload per case, because the React
 * `cache()` keys on argument identity.)
 */

type SiteDoc = { id: string; slug: string }

function fakePayload({
  canonicalOrigin = 'https://canonical.example.com',
  canonicalOriginsBySite = {} as Record<string, string>,
  activeSites = [] as SiteDoc[],
}) {
  const find = vi.fn(async (args: Record<string, unknown>) => {
    const where = (args.where ?? {}) as Record<string, { equals?: string }>
    const docs = where.slug?.equals === 'analytics-e2e' ? [] : activeSites
    const limit = typeof args.limit === 'number' ? args.limit : undefined
    const capped = limit !== undefined ? docs.slice(0, limit) : docs
    return { docs: capped, totalDocs: docs.length }
  })
  const payload = {
    findGlobal: vi.fn(async () => ({ canonicalOrigin, canonicalOriginsBySite })),
    find,
  }
  return { payload: payload as never, find }
}

describe('PERF-05 parity: publicSiteForHost current signature', () => {
  beforeEach(() => {
    delete process.env.LOCAL_E2E_TEST_MODE
  })
  afterEach(() => {
    delete process.env.LOCAL_E2E_TEST_MODE
  })

  it('canonical-origin match returns that site id with NO sites find', async () => {
    const { payload, find } = fakePayload({
      canonicalOriginsBySite: {
        'site-alpha': 'https://alpha.example.com',
        'site-beta': 'https://beta.example.com',
      },
      activeSites: [{ id: 'site-other', slug: 'other' }],
    })
    expect(await publicSiteForHost(payload, 'alpha.example.com')).toBe('site-alpha')
    expect(find).not.toHaveBeenCalled()
  })

  it('fallback branch: single active site + localhost host returns that site id', async () => {
    const { payload, find } = fakePayload({
      activeSites: [{ id: 'only-site', slug: 'only' }],
    })
    expect(await publicSiteForHost(payload, 'localhost:3000')).toBe('only-site')
    // Fallback path on current main (post PERF-04): exactly one
    // count-free sites find per uncached execution.
    expect(find).toHaveBeenCalledTimes(1)
  })

  it('multiple active sites + unknown non-local host returns empty string', async () => {
    const { payload } = fakePayload({
      activeSites: [
        { id: 'site-one', slug: 'one' },
        { id: 'site-two', slug: 'two' },
      ],
    })
    expect(await publicSiteForHost(payload, 'unknown.example.net')).toBe('')
  })

  it('sequential executions with equivalent fixtures return the same site id', async () => {
    const first = fakePayload({ activeSites: [{ id: 'only-site', slug: 'only' }] })
    const second = fakePayload({ activeSites: [{ id: 'only-site', slug: 'only' }] })
    expect(await publicSiteForHost(first.payload, 'localhost:3000')).toBe('only-site')
    expect(await publicSiteForHost(second.payload, 'localhost:3000')).toBe('only-site')
  })
})
