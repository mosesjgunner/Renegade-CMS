/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest'

import { resolveDiscoveryDocument, resolveRedirectForSite } from '@/modules/public/discovery'
import { loadPublicHierarchy } from '@/modules/public/hierarchy'
import { getSiteVisibility, resolvePublicSiteAccess } from '@/modules/public/site-visibility'

/**
 * V1-PERF-06 — loader-counting characterization for the public article
 * path (SCOPE §5 item 8 + the C6 question).
 *
 * The article request's phases call the same loaders with the same
 * arguments: `generateMetadata` resolves discovery + site access, then
 * the page resolves site access, publications, the redirect, the
 * article and discovery AGAIN for the same path (INVENTORY §3.1).
 * This file pins, with a counting fake payload:
 *
 * - the per-execution payload-call counts of ONE loader execution
 *   (these pass before AND after the PERF-06 dedupe — the fix must
 *   not change what a single execution does);
 * - parity: the document the metadata phase resolves is deep-equal to
 *   the document the page phase resolves (passes in both states);
 * - the two-phase total in a NO-STORE context: metadata-phase calls
 *   followed by the same page-phase calls, executed outside any Next
 *   request store. React `cache()` is a passthrough without a store
 *   (probe-verified on this tree: a cached fn called twice in vitest
 *   executes twice), so every loader executes per phase here —
 *   redirects 6 = 3 executions × 2 reads, everything else 2×. This
 *   pins the freshness contract the cached loaders must keep for
 *   store-less callers (route handlers, feeds, workers): sequential
 *   calls resolve fresh, exactly as before the fix. These counts are
 *   identical before and after the fix.
 *
 * C6 scope note: whether Next 16.4.5 gives `generateMetadata` and the
 * page the SAME cache store on a real request cannot be decided in
 * vitest (no store exists here at all). C6 is settled by the A/B
 * bench's per-shape counts (BENCH.md): a cross-phase-shared store
 * shows ~1 discovery execution/req on the article route; per-phase
 * stores show a floor of 2 (metadata pass + render pass). This file
 * pins the parts that are env-independent: per-execution counts,
 * cross-phase parity, and no-store freshness.
 *
 * Fake-payload discipline (PERF-04 pattern): every case builds a
 * FRESH payload object, because the already-`cache()`d settings/theme
 * loaders key on payload identity — a fresh payload is a fresh
 * simulated request.
 */

const ARTICLE_PATH = '/articles/demo'

const contentDoc = {
  id: 'content-1',
  site: 'site-a',
  slug: 'demo',
  canonicalPath: ARTICLE_PATH,
  contentType: 'article',
  status: 'published',
  visibility: 'public',
  title: 'Demo Article',
  summary: 'A demo article.',
  publishedAt: '2026-01-01T00:00:00.000Z',
  authors: [],
  categories: [],
  tags: [],
  topics: [],
  collections: [],
}

const familyDoc = {
  id: 'family-1',
  content: 'content-1',
  latestPublishedRevision: 'rev-1',
}

const revisionDoc = {
  id: 'rev-1',
  title: 'Demo Article',
  createdAt: '2026-01-01T00:00:00.000Z',
  document: { plainTextProjection: 'Demo body text.' },
}

function fakePayload() {
  const findCounts = new Map<string, number>()
  const findByIDCounts = new Map<string, number>()
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)

  const find = vi.fn(async (args: Record<string, unknown>) => {
    const collection = String(args.collection)
    bump(findCounts, collection)
    const whereText = JSON.stringify(args.where ?? {})
    let docs: Array<Record<string, unknown>> = []
    if (
      collection === 'content' &&
      (whereText.includes('"demo"') || whereText.includes(ARTICLE_PATH))
    )
      docs = [contentDoc]
    else if (collection === 'article-family-content') docs = [familyDoc]
    return { docs, totalDocs: docs.length, hasNextPage: false }
  })
  const findByID = vi.fn(async (args: Record<string, unknown>) => {
    const collection = String(args.collection)
    bump(findByIDCounts, collection)
    if (collection === 'revision-records') return revisionDoc
    if (collection === 'sites')
      return { id: String(args.id), name: 'Test Site', visibility: 'public' }
    if (collection === 'content') return contentDoc
    throw new Error(`no fixture for findByID ${collection}`)
  })
  const findGlobal = vi.fn(async () => ({
    siteName: 'Test Site',
    siteDescription: 'A test site.',
    canonicalOrigin: 'https://a.example.com',
    canonicalOriginsBySite: { 'site-a': 'https://a.example.com' },
  }))
  const auth = vi.fn(async () => ({ user: null }))
  const update = vi.fn(async () => ({}))
  const payload = { find, findByID, findGlobal, auth, update }
  return { payload: payload as never, find, findByID, findCounts, findByIDCounts, auth, update }
}

/** Payload calls one article-path discovery execution must make. */
const ONE_DISCOVERY_EXECUTION = {
  redirects: 2, // regex candidates + targeted candidates, no match
  content: 1, // slug lookup
  family: 1, // article-family-content lookup
  revision: 1, // findByID revision-records
} as const

describe('PERF-06 characterization: single loader executions (both states)', () => {
  it('one resolveDiscoveryDocument on the article path makes the pinned calls', async () => {
    const { payload, findCounts, findByIDCounts } = fakePayload()
    const doc = await resolveDiscoveryDocument(payload, { path: ARTICLE_PATH, siteId: 'site-a' })
    expect(doc.title.value).toBe('Demo Article')
    expect(doc.canonicalPath).toBe(ARTICLE_PATH)
    expect(doc.canonicalUrl).toBe(`https://a.example.com${ARTICLE_PATH}`)
    expect(doc.indexability.indexable).toBe(true)
    expect(findCounts.get('public-redirects') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.redirects)
    expect(findCounts.get('content') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.content)
    expect(findCounts.get('article-family-content') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.family)
    expect(findByIDCounts.get('revision-records') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.revision)
  })

  it('one resolveRedirectForSite on a no-match path reads regex + targeted candidates once', async () => {
    const { payload, findCounts } = fakePayload()
    const { resolution, matchedRules } = await resolveRedirectForSite(
      payload,
      'site-a',
      ARTICLE_PATH,
      '',
    )
    expect(resolution).toBeNull()
    expect(matchedRules).toEqual([])
    expect(findCounts.get('public-redirects') ?? 0).toBe(2)
  })

  it('one loadPublicHierarchy reads the site plus four lists', async () => {
    const { payload, findCounts, findByIDCounts } = fakePayload()
    const graph = await loadPublicHierarchy(payload, 'site-a')
    expect(graph.site).toEqual({ id: 'site-a', name: 'Test Site' })
    expect(findByIDCounts.get('sites') ?? 0).toBe(1)
    for (const collection of ['sections', 'categories', 'albums', 'content'])
      expect(findCounts.get(collection) ?? 0).toBe(1)
  })

  it('one getSiteVisibility reads the site record once', async () => {
    const { payload, findByIDCounts } = fakePayload()
    expect(await getSiteVisibility(payload, 'site-a')).toEqual({
      visibility: 'public',
      siteName: 'Test Site',
    })
    expect(findByIDCounts.get('sites') ?? 0).toBe(1)
  })

  it('parity: the metadata-phase document deep-equals the page-phase document', async () => {
    const { payload } = fakePayload()
    const metadataDoc = await resolveDiscoveryDocument(payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
    })
    const pageDoc = await resolveDiscoveryDocument(payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
    })
    expect(pageDoc).toEqual(metadataDoc)
    expect(pageDoc.title.value).toBe('Demo Article')
    expect(pageDoc.schema.jsonLd).toEqual(metadataDoc.schema.jsonLd)
  })
})

describe('PERF-06 characterization: two-phase (metadata → page), no-store floor', () => {
  it('outside a request store every phase resolves fresh, with identical results', async () => {
    const { payload, findCounts, findByIDCounts } = fakePayload()
    const headers = new Headers({ host: 'a.example.com' })

    // Metadata phase (catch-all generateMetadata): access, then discovery.
    const metadataAccess = await resolvePublicSiteAccess(payload, { siteId: 'site-a', headers })
    const metadataDoc = await resolveDiscoveryDocument(payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
    })
    // Page phase: access again, redirect resolution, discovery again.
    const pageAccess = await resolvePublicSiteAccess(payload, { siteId: 'site-a', headers })
    await resolveRedirectForSite(payload, 'site-a', ARTICLE_PATH, '')
    const pageDoc = await resolveDiscoveryDocument(payload, {
      path: ARTICLE_PATH,
      siteId: 'site-a',
    })

    expect(pageAccess).toEqual(metadataAccess)
    expect(pageDoc).toEqual(metadataDoc)
    // No-store floor (identical before and after the fix): two
    // discovery executions (one per phase), plus the page phase's
    // standalone redirect resolution = 3 redirect executions.
    expect(findCounts.get('public-redirects') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.redirects * 3)
    expect(findCounts.get('content') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.content * 2)
    expect(findCounts.get('article-family-content') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.family * 2)
    expect(findByIDCounts.get('revision-records') ?? 0).toBe(ONE_DISCOVERY_EXECUTION.revision * 2)
    // Site visibility is read once per access check without a store.
    expect(findByIDCounts.get('sites') ?? 0).toBe(2)
  })
})
