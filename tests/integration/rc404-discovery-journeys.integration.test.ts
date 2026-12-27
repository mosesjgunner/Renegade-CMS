/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-04 slice S2 — Areas #4–#6 deciding journeys (E3):
 *  #4 Search & Discovery: relevance order, pagination, edit/unpublish/delete
 *     freshness, draft/private/cross-site exclusion, measured p95 latency
 *     over a 200+ document corpus (bound stated up front: p95 < 1000ms).
 *  #5 Complete SEO: metadata, canonical, sitemap projection, redirect
 *     resolution, parseable JSON-LD, quality findings for a planted defect,
 *     and the noindex negative case.
 *  #6 Unified Site Quality Center: scan produces an actionable issue for a
 *     planted defect, the product repair path resolves it on rescan, access
 *     enforcement for non-operator actors, cross-tenant scan rejection, and
 *     the rendered-audit page cap.
 *
 * Everything runs against the real stack (Payload + PostgreSQL search
 * projection, discovery projection, sitemap projection, rendered audit,
 * quality scan service). The rendered-audit fetcher answers from live
 * database state through the product's own redirect resolver and discovery
 * projection — the same pattern as rc309-seo-journey.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'localhost:3000' }),
}))

import config from '../../src/payload.config'
import { seed } from '../../src/scripts/seed'
import {
  discoveryToJsonLd,
  discoveryToMetadata,
  resolveDiscoveryDocument,
  resolveRedirectForSite,
} from '../../src/modules/public/discovery'
import { querySearchProjection } from '../../src/modules/public/search-projection'
import { getSitemapEntries } from '../../src/modules/public/sitemap-projection'
import { runRenderedAudit } from '../../src/modules/public/discovery-audit'
import { persistRenderedAuditLifecycle } from '../../src/modules/public/discovery-lifecycle'
import { attachRenderedAuditRepairs } from '../../src/modules/public/rendered-audit-repair'
import { executeQualityScan, queueQualityScan } from '../../src/modules/quality/service'

const SEARCH_P95_BOUND_MS = 1000
const FILLER_COUNT = 200

const textNode = (text: string) => ({
  type: 'text',
  version: 1,
  text,
  format: 0,
  detail: 0,
  mode: 'normal',
  style: '',
})
const linkNode = (url: string, text: string) => ({
  type: 'link',
  version: 3,
  format: '',
  indent: 0,
  direction: 'ltr',
  fields: { url, linkType: 'custom', newTab: false },
  children: [textNode(text)],
})
const bodyOf = (paragraphs: string[], links: Array<{ url: string; text: string }> = []) => ({
  root: {
    type: 'root',
    version: 1,
    children: [
      ...paragraphs.map((text) => ({
        type: 'paragraph',
        version: 1,
        children: [textNode(text)],
      })),
      ...links.map((link) => ({
        type: 'paragraph',
        version: 1,
        children: [linkNode(link.url, link.text)],
      })),
    ],
  },
})
const extractLinks = (node: any, out: string[] = []): string[] => {
  if (!node || typeof node !== 'object') return out
  if (node.type === 'link' && typeof node.fields?.url === 'string') out.push(node.fields.url)
  const children = node.children ?? node.root?.children ?? []
  for (const child of children) extractLinks(child, out)
  return out
}

type SiteFixture = { siteId: string; publicationId: string; origin: string }

let payload: Payload
let suffix: string
let settingsSnapshot: Record<string, unknown> | null = null
let siteSearch: SiteFixture
let siteOther: SiteFixture
let siteSeo: SiteFixture
let corpusCount = 0

const ids: Record<string, string> = {}
const paths: Record<string, string> = {}

async function makeSite(label: string): Promise<SiteFixture> {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `RC404 ${label} ${suffix}`,
      slug: `rc404-${label}-${suffix}`,
      domain: `${label}-${suffix}.example.test`,
      status: 'published',
    },
    overrideAccess: true,
  } as never)) as any
  const pub = (await payload.create({
    collection: 'publications',
    data: {
      name: `RC404 ${label} Publication ${suffix}`,
      slug: `rc404-${label}-pub-${suffix}`,
      site: String(site.id),
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)) as any
  return {
    siteId: String(site.id),
    publicationId: String(pub.id),
    origin: `http://${label}-${suffix}.example.test`,
  }
}

async function createContent(
  site: SiteFixture,
  key: string,
  overrides: Record<string, unknown>,
): Promise<string> {
  const slug = `${key}-${suffix}`
  const doc = (await payload.create({
    collection: 'content',
    data: {
      site: site.siteId,
      publication: site.publicationId,
      contentType: 'article',
      body: bodyOf([`Body copy for ${key} ${suffix}.`]),
      title: `RC404 ${key} ${suffix}`,
      slug,
      canonicalPath: `/articles/${slug}`,
      summary: `Summary for ${key} ${suffix} with enough detail to describe the page.`,
      status: 'published',
      visibility: 'public',
      publishedAt: new Date(Date.now() - 86_400_000).toISOString(),
      commentsPolicy: 'closed',
      retentionMode: 'permanent',
      removeFromDiscovery: false,
      publicChangeHistoryPolicy: 'summary',
      seoTitle: `RC404 ${key} ${suffix}`,
      seoDescription: `Description for ${key} ${suffix}, written for the discovery journey.`,
      ...overrides,
    },
    overrideAccess: true,
  } as never)) as any
  ids[key] = String(doc.id)
  paths[key] = `/articles/${slug}`
  return ids[key]
}

/** Rendered-audit fetcher backed by live DB state + product projections. */
function makeFetcher(siteId: string) {
  return (async (input: unknown) => {
    const url = new URL(String((input as Request)?.url ?? input))
    const path = url.pathname
    const { resolution } = await resolveRedirectForSite(payload, siteId, path)
    if (resolution && !('error' in resolution))
      return new Response('', { status: resolution.statusCode })
    const found = await payload.find({
      collection: 'content',
      where: { and: [{ site: { equals: siteId } }, { canonicalPath: { equals: path } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    const content = found.docs[0] as any
    if (!content || content.status !== 'published')
      return new Response('not found', { status: 404 })
    const doc = await resolveDiscoveryDocument(payload, { siteId, path })
    if (!doc) return new Response('not found', { status: 404 })
    const meta = discoveryToMetadata(doc)
    const jsonLd = discoveryToJsonLd(doc)
    const anchors = extractLinks(content.body)
      .map((href) => `<a href="${href}">${href}</a>`)
      .join('')
    const robotsMeta = doc.indexability.robotsDirectives.index
      ? ''
      : '<meta name="robots" content="noindex">'
    const html =
      `<!doctype html><html><head><title>${meta.title ?? ''}</title>` +
      `<meta name="description" content="${meta.description ?? ''}">` +
      `<link rel="canonical" href="${doc.canonicalUrl}">${robotsMeta}` +
      `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head>` +
      `<body><h1>${doc.title.value}</h1>${anchors}</body></html>`
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
  }) as unknown as typeof fetch
}

const PUBLIC_RESOLVE = async () => [{ address: '93.184.216.34' }]

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  suffix = randomUUID().slice(0, 8)

  siteSearch = await makeSite('search')
  siteOther = await makeSite('other')
  siteSeo = await makeSite('seo')

  const author = (await payload.create({
    collection: 'authors',
    data: { displayName: `RC404 Author ${suffix}`, slug: `rc404-author-${suffix}` },
    overrideAccess: true,
  } as never)) as any
  ids.author = String(author.id)

  // Pin deterministic site settings (snapshot + restore in afterAll).
  const currentSettings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  } as never)) as any
  settingsSnapshot = {
    canonicalOrigin: currentSettings?.canonicalOrigin ?? null,
    canonicalOriginsBySite: currentSettings?.canonicalOriginsBySite ?? null,
    indexingMode: currentSettings?.indexingMode ?? null,
    launchState: currentSettings?.launchState ?? null,
    seoNoIndex: currentSettings?.seoNoIndex ?? null,
  }
  const kept = Object.fromEntries(
    Object.entries(
      (currentSettings?.canonicalOriginsBySite as Record<string, unknown> | null) ?? {},
    ).filter(([key, value]) => {
      if ([siteSearch.siteId, siteOther.siteId, siteSeo.siteId].includes(key)) return false
      try {
        const hostname = new URL(String(value)).hostname.toLowerCase()
        return hostname !== 'localhost' && hostname !== '127.0.0.1'
      } catch {
        return false
      }
    }),
  )
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOrigin: 'http://localhost:3000',
      canonicalOriginsBySite: {
        ...kept,
        [siteSearch.siteId]: siteSearch.origin,
        [siteOther.siteId]: siteOther.origin,
        [siteSeo.siteId]: siteSeo.origin,
      },
      indexingMode: 'index',
      launchState: 'live',
      seoNoIndex: false,
    },
    overrideAccess: true,
  } as never)

  // ---- #4 corpus: relevance set -------------------------------------------
  // Top hit is unambiguous: the term saturates its title (weight A) and body.
  await createContent(siteSearch, 'top', {
    title: `Zephyrquill zephyrquill zephyrquill handbook ${suffix}`,
    seoTitle: `Zephyrquill handbook ${suffix}`,
    body: bodyOf([
      'zephyrquill zephyrquill zephyrquill zephyrquill zephyrquill',
      'The zephyrquill guide: zephyrquill care, zephyrquill feeding, zephyrquill history.',
    ]),
  })
  await createContent(siteSearch, 'mid', {
    title: `Field notes on unrelated craft ${suffix}`,
    body: bodyOf([
      'A long survey of workshop practice, materials, joinery, finishing, and the daily ' +
        'routine of a small studio that once kept a single zephyrquill on the shelf.',
    ]),
  })
  // Pagination set: exactly seven documents share the pageturn token.
  for (let i = 0; i < 7; i++) {
    await createContent(siteSearch, `page${i}`, {
      title: `Pageturn chronicle part ${i} ${suffix}`,
      body: bodyOf([`pageturn${suffix} entry number ${i} in the chronicle series.`]),
    })
  }
  // Exclusion fixtures: draft, unlisted, and another site's published doc.
  await createContent(siteSearch, 'draftdoc', {
    title: `Zephyrquill draft secrets ${suffix}`,
    status: 'draft',
    body: bodyOf(['zephyrquill draft body that must never be searchable.']),
  })
  await createContent(siteSearch, 'unlisteddoc', {
    title: `Zephyrquill unlisted notes ${suffix}`,
    visibility: 'unlisted',
    body: bodyOf(['zephyrquill unlisted body that must never be searchable.']),
  })
  await createContent(siteOther, 'foreigndoc', {
    title: `Zephyrquill foreign dispatch ${suffix}`,
    body: bodyOf(['zephyrquill body belonging to a different site entirely.']),
  })
  // Freshness fixtures.
  await createContent(siteSearch, 'edittarget', {
    title: `Marigold report ${suffix}`,
    body: bodyOf(['The original marigold wording before any edit.']),
  })
  await createContent(siteSearch, 'unpubtarget', {
    title: `Nightjar bulletin ${suffix}`,
    body: bodyOf(['nightjar bulletin body, live for now.']),
  })
  // Deletion target is a book: published content with editorial revision
  // history is delete-protected by product design (archive instead), while
  // books carry the same search-projection hooks without that guard.
  const deleteBook = (await payload.create({
    collection: 'books',
    data: {
      site: siteSearch.siteId,
      publication: siteSearch.publicationId,
      title: `Foxglove bulletin ${suffix}`,
      description: 'foxglove bulletin description, live for now.',
      slug: `foxglove-${suffix}`,
      canonicalPath: `/books/foxglove-${suffix}`,
      status: 'published',
      publishedAt: new Date().toISOString(),
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)) as any
  ids.deletetarget = String(deleteBook.id)

  // ---- #4 corpus: 200 filler documents ------------------------------------
  for (let i = 0; i < FILLER_COUNT; i++) {
    await createContent(siteSearch, `filler${i}`, {
      title: `Filler dispatch ${i} ${suffix}`,
      body: bodyOf([
        `Filler body ${i}: general notes on publishing operations, scheduling, ` +
          'archiving, and the ordinary work of a small newsroom.',
      ]),
    })
    if ((i + 1) % 50 === 0) console.log(`[rc404] corpus fillers created: ${i + 1}/${FILLER_COUNT}`)
  }
  const corpus = await payload.count({
    collection: 'content',
    where: { site: { equals: siteSearch.siteId } },
    overrideAccess: true,
  } as never)
  corpusCount = corpus.totalDocs
  console.log(`[rc404] search corpus size (site content docs): ${corpusCount}`)
  expect(corpusCount).toBeGreaterThanOrEqual(200)

  // ---- #5 SEO fixtures ------------------------------------------------------
  await createContent(siteSeo, 'seotarget', {
    title: `SEO target page ${suffix}`,
    body: bodyOf(['The target page other pages link to.']),
  })
  await createContent(siteSeo, 'seogood', {
    title: `SEO showcase page ${suffix}`,
    seoTitle: `Showcase ${suffix} | RC404`,
    seoDescription: `The showcase description for ${suffix}, precise and complete.`,
    authors: [{ author: ids.author, displayOrder: 0 }],
    body: bodyOf(
      ['Showcase body copy with a working internal reference.'],
      [{ url: paths.seotarget, text: 'target' }],
    ),
  })
  await createContent(siteSeo, 'seonoindex', {
    title: `SEO hidden page ${suffix}`,
    seoNoIndex: true,
  })
  await createContent(siteSeo, 'seodraft', {
    title: `SEO draft page ${suffix}`,
    status: 'draft',
  })
  await createContent(siteSeo, 'seobroken', {
    title: `SEO broken link page ${suffix}`,
    body: bodyOf(
      ['This page links somewhere that does not exist.'],
      [{ url: `/articles/nowhere-${suffix}`, text: 'nowhere' }],
    ),
  })
  // Redirect rule: the legacy path resolves to the showcase page's path.
  paths.seolegacy = `/articles/legacy-${suffix}`
  await payload.create({
    collection: 'public-redirects',
    data: {
      site: siteSeo.siteId,
      fromPath: paths.seolegacy,
      toPath: paths.seogood,
      match: 'exact',
      statusCode: '308',
      preserveQuery: true,
      enabled: true,
    },
    overrideAccess: true,
  } as never)

  // ---- #6 Quality Center fixture: a book with an invalid canonical URL ----
  const book = (await payload.create({
    collection: 'books',
    data: {
      site: siteSeo.siteId,
      publication: siteSeo.publicationId,
      title: `Quality journey book ${suffix}`,
      description: 'A complete metadata description.',
      slug: `quality-journey-${suffix}`,
      canonicalPath: `/books/quality-journey-${suffix}`,
      status: 'published',
      publishedAt: new Date().toISOString(),
      seoCanonicalURL: 'invalid',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)) as any
  ids.book = String(book.id)
}, 900_000)

afterAll(async () => {
  if (settingsSnapshot) {
    await payload
      .updateGlobal({
        slug: 'site-settings',
        data: settingsSnapshot,
        overrideAccess: true,
      } as never)
      .catch(() => undefined)
  }
  await payload?.db?.destroy?.()
})

describe('RC4-04 #4 Search & Discovery', () => {
  it('returns the relevance-crafted document first and only public same-site hits', async () => {
    const result = await querySearchProjection(payload, {
      siteId: siteSearch.siteId,
      query: 'zephyrquill',
      pageSize: 50,
    })
    const hitIds = result.hits.map((hit) => String(hit.id))
    expect(result.total).toBeGreaterThanOrEqual(2)
    expect(hitIds[0]).toBe(ids.top)
    expect(hitIds).toContain(ids.mid)
    // RED GATE: draft, unlisted and foreign-site documents never appear.
    expect(hitIds).not.toContain(ids.draftdoc)
    expect(hitIds).not.toContain(ids.unlisteddoc)
    expect(hitIds).not.toContain(ids.foreigndoc)
    // The foreign doc IS searchable from its own site (isolation, not absence).
    const foreign = await querySearchProjection(payload, {
      siteId: siteOther.siteId,
      query: 'zephyrquill',
      pageSize: 50,
    })
    expect(foreign.hits.map((hit) => String(hit.id))).toContain(ids.foreigndoc)
  })

  it('pagination walks the full result set without repeats', async () => {
    const seen: string[] = []
    let page = 1
    let pageCount = 1
    let total = 0
    do {
      const result = await querySearchProjection(payload, {
        siteId: siteSearch.siteId,
        query: `pageturn${suffix}`,
        page,
        pageSize: 3,
      })
      total = result.total
      pageCount = result.pageCount
      seen.push(...result.hits.map((hit) => String(hit.id)))
      page++
    } while (page <= pageCount)
    expect(total).toBe(7)
    expect(pageCount).toBe(3)
    expect(seen).toHaveLength(7)
    expect(new Set(seen).size).toBe(7)
    expect(new Set(seen)).toEqual(new Set([0, 1, 2, 3, 4, 5, 6].map((i) => ids[`page${i}`])))
  })

  it('reflects edits, unpublishing and deletion in the public index', async () => {
    const newToken = `quillshift${suffix.replaceAll('-', '')}`
    await payload.update({
      collection: 'content',
      id: ids.edittarget,
      data: { body: bodyOf([`Revised wording carrying the marker ${newToken}.`]) },
      overrideAccess: true,
    } as never)
    const afterEdit = await querySearchProjection(payload, {
      siteId: siteSearch.siteId,
      query: newToken,
      pageSize: 10,
    })
    expect(afterEdit.hits.map((hit) => String(hit.id))).toContain(ids.edittarget)

    await payload.update({
      collection: 'content',
      id: ids.unpubtarget,
      data: { status: 'draft' },
      overrideAccess: true,
    } as never)
    const afterUnpublish = await querySearchProjection(payload, {
      siteId: siteSearch.siteId,
      query: 'nightjar',
      pageSize: 10,
    })
    expect(afterUnpublish.hits.map((hit) => String(hit.id))).not.toContain(ids.unpubtarget)

    const beforeDelete = await querySearchProjection(payload, {
      siteId: siteSearch.siteId,
      query: 'foxglove',
      pageSize: 10,
    })
    expect(beforeDelete.hits.map((hit) => String(hit.id))).toContain(ids.deletetarget)
    await payload.delete({
      collection: 'books',
      id: ids.deletetarget,
      overrideAccess: true,
    } as never)
    const afterDelete = await querySearchProjection(payload, {
      siteId: siteSearch.siteId,
      query: 'foxglove',
      pageSize: 10,
    })
    expect(afterDelete.hits.map((hit) => String(hit.id))).not.toContain(ids.deletetarget)
  })

  it(`measures p95 search latency over the corpus (bound stated up front: < ${SEARCH_P95_BOUND_MS}ms)`, async () => {
    const samples: number[] = []
    const iterations = 30
    for (let i = 0; i < iterations; i++) {
      const started = performance.now()
      const result = await querySearchProjection(payload, {
        siteId: siteSearch.siteId,
        query: 'zephyrquill',
        pageSize: 10,
      })
      samples.push(performance.now() - started)
      expect(result.hits.length).toBeGreaterThan(0)
    }
    samples.sort((a, b) => a - b)
    const p95 = samples[Math.max(0, Math.ceil(0.95 * samples.length) - 1)]!
    const median = samples[Math.floor(samples.length / 2)]!
    console.log(
      `[rc404-search-perf] corpus=${corpusCount} docs samples=${iterations} ` +
        `median=${median.toFixed(1)}ms p95=${p95.toFixed(1)}ms bound=${SEARCH_P95_BOUND_MS}ms`,
    )
    expect(p95).toBeLessThan(SEARCH_P95_BOUND_MS)
  }, 120_000)
})

describe('RC4-04 #5 Complete SEO', () => {
  it('exposes metadata, canonical URL and parseable JSON-LD for a published page', async () => {
    const doc = await resolveDiscoveryDocument(payload, {
      siteId: siteSeo.siteId,
      path: paths.seogood,
    })
    expect(doc).toBeTruthy()
    const expectedCanonical = `${siteSeo.origin}${paths.seogood}`
    expect(doc!.canonicalUrl).toBe(expectedCanonical)

    const meta = discoveryToMetadata(doc!)
    expect(meta.title).toBeTruthy()
    expect(String(meta.title)).toContain(`Showcase ${suffix}`)
    expect(meta.description).toBe(`The showcase description for ${suffix}, precise and complete.`)
    expect(meta.alternates?.canonical).toBe(expectedCanonical)
    expect(meta.robots).toMatchObject({ index: true })

    const jsonLd = discoveryToJsonLd(doc!)
    const parsed = JSON.parse(JSON.stringify(jsonLd)) as any
    expect(parsed['@context']).toBe('https://schema.org')
    const graph: any[] = parsed['@graph'] ?? []
    expect(graph.some((node) => node['@type'] === 'WebPage')).toBe(true)
    expect(graph.some((node) => node['@type'] === 'Article')).toBe(true)
  })

  it('includes the page in the sitemap projection and resolves the redirect rule old → new', async () => {
    const entries = await getSitemapEntries(payload, siteSeo.siteId)
    const urls = entries.map((entry) => entry.url)
    expect(urls).toContain(`${siteSeo.origin}${paths.seogood}`)
    expect(urls).toContain(`${siteSeo.origin}${paths.seotarget}`)

    const { resolution } = await resolveRedirectForSite(payload, siteSeo.siteId, paths.seolegacy)
    expect(resolution && !('error' in resolution) ? resolution.target : null).toBe(paths.seogood)
    expect(resolution && !('error' in resolution) ? resolution.statusCode : null).toBe(308)
    const legacyDoc = await resolveDiscoveryDocument(payload, {
      siteId: siteSeo.siteId,
      path: paths.seolegacy,
    })
    expect(legacyDoc?.redirect.isRedirect).toBe(true)
    expect(legacyDoc?.redirect.targetUrl).toBe(paths.seogood)
  })

  it('produces quality findings for a page with a known defect', async () => {
    // Broken internal link: the rendered audit flags it and the lifecycle
    // persists an actionable quality-issue row for this site.
    const audit = await runRenderedAudit({
      origin: siteSeo.origin,
      paths: [`${siteSeo.origin}${paths.seobroken}`],
      fetcher: makeFetcher(siteSeo.siteId),
      resolve: PUBLIC_RESOLVE as never,
      allowPrivate: true,
      concurrency: 1,
    })
    const brokenUrl = `${siteSeo.origin}${paths.seobroken}`
    expect(
      audit.issues.some(
        (issue) => issue.url === brokenUrl && issue.ruleId === 'DISC-05-INTERNAL-LINK-UNREACHABLE',
      ),
    ).toBe(true)
    const brokenDoc = await resolveDiscoveryDocument(payload, {
      siteId: siteSeo.siteId,
      path: paths.seobroken,
    })
    expect(brokenDoc?.revisions.collection).toBe('content')
    const repairedIssues = attachRenderedAuditRepairs(audit.issues, brokenDoc ? [brokenDoc] : [])
    const lifecycle = await persistRenderedAuditLifecycle(payload, siteSeo.siteId, repairedIssues, {
      state: audit.scope.state,
      eligible: audit.scope.eligible,
      examined: audit.scope.examined,
      failed: audit.scope.failed,
      skipped: audit.scope.skipped.length,
      complete: audit.scope.complete,
      examinedUrls: audit.pages.filter((p) => p.status > 0).map((p) => p.url),
      inboundLinksComplete: false,
    })
    expect(lifecycle.created + lifecycle.updated).toBeGreaterThanOrEqual(1)
    const row = (
      await payload.find({
        collection: 'quality-issues',
        where: {
          and: [
            { site: { equals: siteSeo.siteId } },
            {
              dedupeKey: {
                equals: `disc-05:${siteSeo.siteId}:DISC-05-INTERNAL-LINK-UNREACHABLE:${brokenUrl}`,
              },
            },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs[0] as any
    expect(row).toBeTruthy()
    expect(row.status).toBe('open')
    // Actionable: the row carries the finding evidence and a repair target.
    expect(String(row.message ?? '')).not.toBe('')
    expect(row.repairUrl).toBe(`/admin/collections/content/${brokenDoc?.revisions.entityId}`)
  })

  it('negative case: a noindex page is excluded from the sitemap and carries the noindex directive', async () => {
    const doc = await resolveDiscoveryDocument(payload, {
      siteId: siteSeo.siteId,
      path: paths.seonoindex,
    })
    expect(doc).toBeTruthy()
    expect(doc!.indexability.indexable).toBe(false)
    expect(doc!.indexability.robotsDirectives.index).toBe(false)
    const meta = discoveryToMetadata(doc!)
    expect(meta.robots).toMatchObject({ index: false })

    const entries = await getSitemapEntries(payload, siteSeo.siteId)
    const urls = entries.map((entry) => entry.url)
    expect(urls.some((url) => url.includes(paths.seonoindex))).toBe(false)
    // The draft page is excluded too (sitemap holds public indexable only).
    expect(urls.some((url) => url.includes(paths.seodraft))).toBe(false)
  })
})

describe('RC4-04 #6 Unified Site Quality Center', () => {
  it('scan finds the planted defect, the repair path resolves it on rescan', async () => {
    const scan = (await payload.create({
      collection: 'quality-scans',
      data: { site: siteSeo.siteId, targetType: 'book', targetId: ids.book, status: 'queued' },
      overrideAccess: true,
    } as never)) as any
    const summary = await executeQualityScan(payload, { scanId: scan.id })
    expect(summary.findings).toBeGreaterThanOrEqual(1)
    const issue = (
      await payload.find({
        collection: 'quality-issues',
        where: {
          and: [{ scan: { equals: scan.id } }, { targetId: { equals: ids.book } }],
        },
        limit: 10,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs.find((doc: any) => String(doc.message ?? '').includes('Canonical')) as any
    expect(issue).toBeTruthy()
    expect(issue.status).toBe('open')
    expect(issue.severity).toBe('publication_blocking')
    // Actionable: the row carries remediation guidance and a repair URL.
    expect(String(issue.remediation?.text ?? '')).not.toBe('')
    expect(String(issue.repairUrl ?? '')).not.toBe('')

    // Repair through the product's normal write path, then rescan.
    await payload.update({
      collection: 'books',
      id: ids.book,
      data: { seoCanonicalURL: null },
      overrideAccess: true,
    } as never)
    const rescan = (await payload.create({
      collection: 'quality-scans',
      data: { site: siteSeo.siteId, targetType: 'book', targetId: ids.book, status: 'queued' },
      overrideAccess: true,
    } as never)) as any
    const rescanSummary = await executeQualityScan(payload, { scanId: rescan.id })
    expect(rescanSummary.resolved).toBeGreaterThanOrEqual(1)
    const after = await payload.findByID({
      collection: 'quality-issues',
      id: issue.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((after as any).status).toBe('resolved')
  })

  it('enforces access: a non-operator actor cannot run audits or read another site\u2019s results', async () => {
    // A staff user with no member-site grants is not an operator anywhere.
    const seededUser = (
      await payload.find({
        collection: 'users',
        where: { email: { equals: 'river@example.test' } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs[0] as any
    expect(seededUser).toBeTruthy()
    const nonOperator = { ...seededUser, role: 'staff', member: null, isGlobalOwner: false } as any

    const readAttempt = await payload
      .find({
        collection: 'quality-issues',
        where: { site: { equals: siteSeo.siteId } },
        limit: 10,
        depth: 0,
        overrideAccess: false,
        user: nonOperator,
      } as never)
      .catch(() => null)
    expect(readAttempt === null || readAttempt.totalDocs === 0).toBe(true)

    await expect(
      payload.create({
        collection: 'quality-scans',
        data: { site: siteSeo.siteId, targetType: 'book', targetId: ids.book, status: 'queued' },
        overrideAccess: false,
        user: nonOperator,
      } as never),
    ).rejects.toThrow()

    // Cross-tenant bound: even the service layer refuses to queue a scan
    // for a target that belongs to a different site.
    await expect(
      queueQualityScan(payload, {
        siteId: siteOther.siteId,
        targetType: 'book',
        targetId: ids.book,
      }),
    ).rejects.toThrow('tenant boundaries')
  })

  it('bounds the rendered audit: pages over the maxPages cap are skipped, not crawled', async () => {
    const audit = await runRenderedAudit({
      origin: siteSeo.origin,
      paths: [
        `${siteSeo.origin}${paths.seogood}`,
        `${siteSeo.origin}${paths.seotarget}`,
        `${siteSeo.origin}${paths.seobroken}`,
      ],
      fetcher: makeFetcher(siteSeo.siteId),
      resolve: PUBLIC_RESOLVE as never,
      allowPrivate: true,
      concurrency: 1,
      maxPages: 1,
    })
    expect(audit.pages).toHaveLength(1)
    expect(audit.scope.skipped.length).toBeGreaterThanOrEqual(2)
    expect(audit.scope.skipped.some((entry) => entry.reason.includes('maxPages cap'))).toBe(true)
  })
})
