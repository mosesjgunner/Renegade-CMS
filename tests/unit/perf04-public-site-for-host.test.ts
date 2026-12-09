import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * V1-PERF-04 characterization tests for `publicSiteForHost`.
 *
 * These pin the CURRENT observable host-resolution behaviour before the
 * count-free conversion of the three `sites` finds in
 * `src/modules/public/site-scope.ts`. They must pass unchanged both
 * before and after that conversion: the conversion may change the
 * (never-read) `totalDocs` of the underlying finds, but never the
 * returned site id or which finds are issued on the early-return paths.
 *
 * React `cache()` note: both `publicSiteForHost` and the
 * `resolveSiteSettings` it calls are `cache()`-wrapped, keyed by their
 * arguments. Every case below builds a FRESH payload object, so each
 * call is a distinct cache key and no case can observe another case's
 * memoized result (the pattern the existing site-settings-multisite and
 * host-theme-cycle suites rely on when they vary the host; here the
 * fixture itself varies, so the payload identity must vary too).
 */

type SiteDoc = { id: string; slug: string }

function fakePayload({
  canonicalOrigin = 'https://canonical.example.com',
  canonicalOriginsBySite = {} as Record<string, string>,
  activeSites = [] as SiteDoc[],
  e2eSite = null as SiteDoc | null,
}) {
  const find = vi.fn(async (args: Record<string, unknown>) => {
    const where = (args.where ?? {}) as Record<string, { equals?: string }>
    let docs: SiteDoc[]
    if (where.slug?.equals === 'analytics-e2e') {
      docs = e2eSite ? [e2eSite] : []
    } else {
      // lifecycle equals 'active'
      docs = activeSites
    }
    // Emulate the installed Payload find: an explicit limit caps docs;
    // without a limit the paginated default also caps (at 10). The
    // fixtures here stay well below either cap.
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

describe('PERF-04 characterization: publicSiteForHost', () => {
  beforeEach(() => {
    delete process.env.LOCAL_E2E_TEST_MODE
  })
  afterEach(() => {
    delete process.env.LOCAL_E2E_TEST_MODE
  })

  it('(a) exactly one canonicalOriginsBySite host match returns that site id with NO sites find', async () => {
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

  it('(b) multiple origin matches return empty string', async () => {
    const { payload, find } = fakePayload({
      canonicalOriginsBySite: {
        'site-alpha': 'https://shared.example.com',
        'site-beta': 'https://shared.example.com:443',
      },
      activeSites: [{ id: 'site-alpha', slug: 'alpha' }],
    })
    expect(await publicSiteForHost(payload, 'shared.example.com')).toBe('')
    expect(find).not.toHaveBeenCalled()
  })

  it('(c) no origin match + exactly one active site + localhost host returns that site id', async () => {
    const { payload } = fakePayload({
      activeSites: [{ id: 'only-site', slug: 'only' }],
    })
    expect(await publicSiteForHost(payload, 'localhost:3000')).toBe('only-site')
  })

  it('(d) no origin match + single active site + canonical-origin host returns that site id', async () => {
    const { payload } = fakePayload({
      canonicalOrigin: 'https://canonical.example.com',
      activeSites: [{ id: 'only-site', slug: 'only' }],
    })
    expect(await publicSiteForHost(payload, 'canonical.example.com')).toBe('only-site')
  })

  it('(e) no origin match + multiple active sites + unknown non-local host returns empty string', async () => {
    const { payload } = fakePayload({
      activeSites: [
        { id: 'site-one', slug: 'one' },
        { id: 'site-two', slug: 'two' },
      ],
    })
    expect(await publicSiteForHost(payload, 'unknown.example.net')).toBe('')
  })

  it('(f) primary-site fallback: local host + a site lacking a canonicalOriginsBySite entry returns that site id', async () => {
    const { payload } = fakePayload({
      canonicalOriginsBySite: { 'site-mapped': 'https://mapped.example.com' },
      activeSites: [
        { id: 'site-mapped', slug: 'mapped' },
        { id: 'site-primary', slug: 'primary' },
      ],
    })
    expect(await publicSiteForHost(payload, 'localhost:3000')).toBe('site-primary')
  })

  it('(g) LOCAL_E2E_TEST_MODE + localhost + analytics-e2e site present returns the e2e site id', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const { payload } = fakePayload({
      activeSites: [
        { id: 'site-one', slug: 'one' },
        { id: 'site-two', slug: 'two' },
      ],
      e2eSite: { id: 'e2e-site', slug: 'analytics-e2e' },
    })
    expect(await publicSiteForHost(payload, 'localhost:3000')).toBe('e2e-site')
  })
})
