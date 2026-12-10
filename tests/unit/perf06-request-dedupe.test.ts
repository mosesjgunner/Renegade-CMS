/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest'

import {
  getAllIndexableDiscoveryDocuments,
  resolveDiscoveryDocument,
  resolveRedirectForSite,
} from '@/modules/public/discovery'
import { loadPublicHierarchy, publicContentHierarchyTrail } from '@/modules/public/hierarchy'
import { loadPublicPublication } from '@/modules/public/publications'
import { getSiteVisibility, resolvePublicSiteAccess } from '@/modules/public/site-visibility'

/**
 * V1-PERF-06 — keying-safety + parity tests for the Phase 1 dedupe
 * (SCOPE §4/§5 items 3, 4, 6, 8).
 *
 * Environment note (probe-verified on this tree): React `cache()` is
 * a passthrough in vitest — there is no Next request store, so a
 * cached function executes on every call here. Execution-count
 * dedupe under a real request store is therefore proven by the lane's
 * A/B bench (BENCH.md), not by this file. What this file pins is the
 * part that must hold in EVERY environment, and that any dedupe
 * mechanism (present or future) must satisfy:
 *
 * - Keying safety: results are always the ones belonging to the
 *   call's own site / path / query / actor. Two sites interleaved in
 *   one request never share a document, hierarchy or publication;
 *   two actors (two Headers objects) on a private site never share
 *   an access result — the anonymous caller is denied even when the
 *   operator's allowed result was resolved first, and each distinct
 *   headers object is auth-evaluated at least once.
 * - Parity: repeated identical calls return deep-equal results.
 * - Bypass semantics: a caller-supplied `record` or explicit `now`
 *   never goes through the scalar-keyed cache — the supplied record's
 *   own fields are what get rendered, and the underlying loader
 *   demonstrably re-executes (these counts DO hold in this env,
 *   because the bypass runs the uncached resolver directly).
 * - Redirect dedupe is read-only: the loader never writes hit
 *   counts; `matchedRules` still carry the hitCount the page needs
 *   for its per-request telemetry write.
 * - Freshness: a fresh payload object (the next request, PERF-04
 *   pattern) re-executes and honors mutated fixture state.
 */

const ARTICLE_PATH = '/articles/demo'

function makeContent(siteId: string, title: string) {
  return {
    id: `content-${siteId}`,
    site: siteId,
    slug: 'demo',
    canonicalPath: ARTICLE_PATH,
    contentType: 'article',
    status: 'published',
    visibility: 'public',
    title,
    summary: 'A demo article.',
    publishedAt: '2026-01-01T00:00:00.000Z',
    authors: [],
    categories: [],
    tags: [],
    topics: [],
    collections: [],
  }
}

function fakePayload(options: { siteVisibility?: string } = {}) {
  const findCounts = new Map<string, number>()
  const findByIDCounts = new Map<string, number>()
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  const state = {
    siteVisibility: options.siteVisibility ?? 'public',
    redirectRows: [] as Array<Record<string, unknown>>,
  }

  const find = vi.fn(async (args: Record<string, unknown>) => {
    const collection = String(args.collection)
    bump(findCounts, collection)
    const whereText = JSON.stringify(args.where ?? {})
    let docs: Array<Record<string, unknown>> = []
    if (collection === 'public-redirects') {
      docs = state.redirectRows.filter((row) => {
        if (whereText.includes('"regex"')) return row.match === 'regex'
        return row.match !== 'regex' && whereText.includes(String(row.fromPath))
      })
    } else if (
      collection === 'content' &&
      (whereText.includes('"demo"') || whereText.includes('"published"'))
    ) {
      docs = [
        whereText.includes('"site-b"')
          ? makeContent('site-b', 'Site B Article')
          : makeContent('site-a', 'Site A Article'),
      ]
    } else if (collection === 'article-family-content') {
      // Site-b's article has no family fixture: its discovery title
      // then comes from the content record itself, while site-a's
      // comes from its published revision (same title, by fixture).
      docs = whereText.includes('site-b')
        ? []
        : [{ id: 'family-1', content: 'content-site-a', latestPublishedRevision: 'rev-1' }]
    } else if (collection === 'publications') {
      docs = whereText.includes('"site-b"')
        ? [{ id: 'pub-b', site: 'site-b', name: 'Site B Publication' }]
        : [{ id: 'pub-a', site: 'site-a', name: 'Site A Publication' }]
    }
    return { docs, totalDocs: docs.length, hasNextPage: false }
  })
  const findByID = vi.fn(async (args: Record<string, unknown>) => {
    const collection = String(args.collection)
    bump(findByIDCounts, collection)
    if (collection === 'revision-records')
      return {
        id: 'rev-1',
        title: 'Site A Article',
        createdAt: '2026-01-01T00:00:00.000Z',
        document: { plainTextProjection: 'Demo body text.' },
      }
    if (collection === 'sites')
      return {
        id: String(args.id),
        name: String(args.id) === 'site-b' ? 'Site B' : 'Test Site',
        visibility: state.siteVisibility,
      }
    if (collection === 'content') return makeContent('site-a', 'Site A Article')
    throw new Error(`no fixture for findByID ${collection}`)
  })
  const findGlobal = vi.fn(async () => ({
    siteName: 'Test Site',
    siteDescription: 'A test site.',
    canonicalOrigin: 'https://a.example.com',
    canonicalOriginsBySite: {
      'site-a': 'https://a.example.com',
      'site-b': 'https://b.example.com',
    },
  }))
  const auth = vi.fn(async (args: { headers: Headers }) => ({
    user:
      args.headers.get('x-actor') === 'operator'
        ? {
            id: 'op-1',
            role: 'owner',
            isGlobalOwner: true,
            authorizedSiteIds: ['site-a'],
          }
        : null,
  }))
  const update = vi.fn(async () => ({}))
  const payload = { find, findByID, findGlobal, auth, update }
  return { payload: payload as never, findCounts, findByIDCounts, auth, update, state }
}

describe('PERF-06 keying: discovery', () => {
  it('identical calls return identical documents; a different path resolves its own document', async () => {
    const { payload, findCounts } = fakePayload()
    const first = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    const second = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    expect(second).toEqual(first)

    const home = await resolveDiscoveryDocument(payload, { path: '/', siteId: 'site-a' })
    expect(home.canonicalPath).toBe('/')
    expect(home.title.value).not.toBe(first.title.value)
    // The home resolution executed its own redirect reads.
    expect(findCounts.get('public-redirects') ?? 0).toBeGreaterThan(2)
  })

  it('cross-site: interleaved site-a / site-b calls never share a document', async () => {
    const { payload } = fakePayload()
    const a1 = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    const b1 = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-b' })
    const a2 = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    expect(a1.title.value).toBe('Site A Article')
    expect(a1.canonicalUrl).toBe(`https://a.example.com${ARTICLE_PATH}`)
    expect(b1.title.value).toBe('Site B Article')
    expect(b1.canonicalUrl).toBe(`https://b.example.com${ARTICLE_PATH}`)
    expect(a2).toEqual(a1)
  })

  it('a caller-supplied record bypasses the cache and renders the record itself', async () => {
    const { payload, findCounts } = fakePayload()
    const byPath = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    expect(byPath.title.value).toBe('Site A Article')
    // seoTitle is the explicit override, so it is the record's own
    // title that must surface — not the path resolution's.
    const record = { ...makeContent('site-a', 'Ignored Title'), seoTitle: 'Supplied Record Title' }
    const byRecord = await resolveDiscoveryDocument(payload, {
      collection: 'content',
      record,
      siteId: 'site-a',
    })
    expect(byRecord.title.value).toBe('Supplied Record Title')
    // The record call executed the builder itself (family lookup ran
    // a second time); it was not served the path call's result. This
    // holds under a real request store too: the bypass never enters
    // the scalar-keyed cache.
    expect(findCounts.get('article-family-content') ?? 0).toBe(2)
  })

  it('an explicit `now` bypasses the cache (never keyed on a timestamp)', async () => {
    const { payload, findCounts } = fakePayload()
    await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    await resolveDiscoveryDocument(payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
      now: new Date('2026-06-01T00:00:00.000Z'),
    })
    expect(findCounts.get('content') ?? 0).toBe(2)
  })

  it('freshness: the next request (fresh payload) re-executes', async () => {
    const first = fakePayload()
    const doc1 = await resolveDiscoveryDocument(first.payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
    })
    expect(doc1.title.value).toBe('Site A Article')
    const second = fakePayload()
    const doc2 = await resolveDiscoveryDocument(second.payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
    })
    expect(doc2.title.value).toBe('Site A Article')
    expect(second.findCounts.get('content') ?? 0).toBe(1)
  })
})

describe('PERF-06 keying: getAllIndexableDiscoveryDocuments', () => {
  it('repeated calls return the same set; a different site resolves its own base URLs', async () => {
    const { payload } = fakePayload()
    const first = await getAllIndexableDiscoveryDocuments(payload, 'site-a')
    const second = await getAllIndexableDiscoveryDocuments(payload, 'site-a')
    expect(second).toEqual(first)
    expect(first.some((doc) => doc.canonicalPath === ARTICLE_PATH)).toBe(true)
    expect(first.every((doc) => doc.canonicalUrl.startsWith('https://a.example.com'))).toBe(true)

    const siteB = await getAllIndexableDiscoveryDocuments(payload, 'site-b')
    expect(siteB.length).toBeGreaterThan(0)
    expect(siteB.every((doc) => doc.canonicalUrl.startsWith('https://b.example.com'))).toBe(true)
  })
})

describe('PERF-06 keying: redirects (read-only; hit writes stay with the caller)', () => {
  it('identical (siteId, path, query) resolutions agree; a new query re-resolves', async () => {
    const { payload, findCounts, update } = fakePayload()
    const first = await resolveRedirectForSite(payload, 'site-a', '/old', '?a=1')
    const second = await resolveRedirectForSite(payload, 'site-a', '/old', '?a=1')
    expect(second).toEqual(first)
    const before = findCounts.get('public-redirects') ?? 0
    await resolveRedirectForSite(payload, 'site-a', '/old', '?a=2')
    expect(findCounts.get('public-redirects') ?? 0).toBeGreaterThan(before)
    expect(update).not.toHaveBeenCalled()
  })

  it('matched rules still carry hitCount for the page telemetry write, and the loader never writes', async () => {
    const { payload, update, state } = fakePayload()
    state.redirectRows = [
      {
        id: 'rule-1',
        fromPath: '/old',
        toPath: '/new',
        match: 'exact',
        statusCode: 301,
        preserveQuery: true,
        enabled: true,
        hitCount: 7,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]
    const { resolution, matchedRules } = await resolveRedirectForSite(payload, 'site-a', '/old', '')
    expect(resolution).toEqual({ target: '/new', statusCode: 301, ruleIds: ['rule-1'] })
    expect(matchedRules).toHaveLength(1)
    expect(matchedRules[0]?.hitCount).toBe(7)
    // The page performs the hit-count update itself, once per request,
    // from exactly this data — dedupe of the READ cannot suppress it.
    expect(update).not.toHaveBeenCalled()
  })
})

describe('PERF-06 keying: hierarchy', () => {
  it('loadPublicHierarchy returns each site its own graph', async () => {
    const { payload } = fakePayload()
    const a1 = await loadPublicHierarchy(payload, 'site-a')
    const a2 = await loadPublicHierarchy(payload, 'site-a')
    const b = await loadPublicHierarchy(payload, 'site-b')
    expect(a2).toEqual(a1)
    expect(a1.site).toEqual({ id: 'site-a', name: 'Test Site' })
    expect(b.site).toEqual({ id: 'site-b', name: 'Site B' })
  })

  it('publicContentHierarchyTrail is stable per (site, content)', async () => {
    const { payload } = fakePayload()
    const first = await publicContentHierarchyTrail(payload, 'site-a', 'content-site-a')
    const second = await publicContentHierarchyTrail(payload, 'site-a', 'content-site-a')
    expect(second).toEqual(first)
    // The fixture content carries no collections, so the trail is empty.
    expect(first).toEqual([])
  })
})

describe('PERF-06 keying: shared publications loader', () => {
  it('returns each site its own publication; an empty site id queries nothing', async () => {
    const { payload, findCounts } = fakePayload()
    const a1 = await loadPublicPublication(payload, 'site-a')
    const a2 = await loadPublicPublication(payload, 'site-a')
    const b = await loadPublicPublication(payload, 'site-b')
    expect(a2).toEqual(a1)
    expect(a1?.name).toBe('Site A Publication')
    expect(b?.name).toBe('Site B Publication')
    const before = findCounts.get('publications') ?? 0
    expect(await loadPublicPublication(payload, '')).toBeUndefined()
    expect(findCounts.get('publications') ?? 0).toBe(before)
  })
})

describe('PERF-06 keying: site access (F4)', () => {
  it('two actors in one request never share an access result', async () => {
    const { payload, auth } = fakePayload({ siteVisibility: 'private' })
    const operatorHeaders = new Headers({ 'x-actor': 'operator' })
    const anonymousHeaders = new Headers({})

    const operator = await resolvePublicSiteAccess(payload, {
      siteId: 'site-a',
      headers: operatorHeaders,
    })
    const anonymous = await resolvePublicSiteAccess(payload, {
      siteId: 'site-a',
      headers: anonymousHeaders,
    })
    const operatorAgain = await resolvePublicSiteAccess(payload, {
      siteId: 'site-a',
      headers: operatorHeaders,
    })

    expect(operator.allowed).toBe(true)
    // The anonymous call was NOT served the operator's result, even
    // though the operator's was resolved first.
    expect(anonymous.allowed).toBe(false)
    expect(operatorAgain).toEqual(operator)
    // Each distinct headers object was auth-evaluated at least once
    // (exactly once per object under a real request store; the
    // no-store unit env re-evaluates the repeat call too).
    expect(auth.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('visibility change is honored on the next request (fresh payload)', async () => {
    const before = fakePayload({ siteVisibility: 'public' })
    expect((await getSiteVisibility(before.payload, 'site-a')).visibility).toBe('public')
    const after = fakePayload({ siteVisibility: 'private' })
    expect((await getSiteVisibility(after.payload, 'site-a')).visibility).toBe('private')
    expect(after.findByIDCounts.get('sites') ?? 0).toBe(1)
  })
})
