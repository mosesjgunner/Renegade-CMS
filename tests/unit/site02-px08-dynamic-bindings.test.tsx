/**
 * SITE-02 PX-08 — dynamic bindings and queries.
 *
 * The §8 PX-08 acceptance demonstrations as fixtures: the typed public
 * collection adapters execute the frozen R1 bounded-query vocabulary
 * (collections {content, events, albums, discussions}, limit 1..24,
 * sort, tag) with execution-time re-validation; the permission-aware
 * projection drops drafts, unlisted records, entitlement-gated
 * records, foreign-site records and bad paths from lists, and
 * projects a gated single item LOCKED (title only — no href, no
 * excerpt, no payload); query cost is bounded and proven (one find
 * per distinct query per document, identical queries shared through
 * the adapter cache — no N+1); revision-R1 bindings EXECUTE for the
 * first time (query bindings resolve through the adapter, reference
 * bindings project the reference's public face, foreign references
 * resolve unavailable) including inside container slot children; the
 * query list/item components render results, empty and unavailable
 * states honestly; the PX-05 filed-forward surfaces land — the
 * product carousel (commerce adapter, the catalog route's own price
 * and availability rules) and the filterable portfolio grid (the
 * portfolio module's own published gate; members pages excluded);
 * and the visitor filter island filters the already-rendered bounded
 * set without fetching. See docs/v1/site/evidence/SITE-02-PX-08/RESULT.md.
 */
// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { PresentationDocument } from '@/modules/presentation/contracts'
import { QueryFilter } from '@/modules/presentation/QueryFilter'
import { renderPresentation } from '@/modules/presentation/document'
import {
  hydratePublicComposition,
  hydratePublicQueries,
} from '@/modules/presentation/public-queries'
import {
  createQueryAdapterCache,
  normalizeBoundedQuery,
  resolvePublicReference,
  runPortfolioQuery,
  runProductQuery,
  runPublicQuery,
} from '@/modules/presentation/query-adapters'
import { resolveTheme } from '@/modules/presentation/registry'
import { starterComponents } from '@/modules/presentation/themes/components'
import { formatMinorMoney } from '@/modules/commerce/catalog'
import {
  renderLayout,
  validateLayout,
  type LayoutBlock,
  type PageLayout,
} from '@/modules/public/page-builder'
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}

const block = (component: string, props: Record<string, unknown> = {}, id = 'b-1'): LayoutBlock =>
  ({
    id,
    component,
    componentVersion: 1,
    props: { title: 'Sample heading', ...commonProps, variant: 'default', ...props },
  }) as LayoutBlock

const render = (component: string, props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    starterComponents[component].render({ title: 'Sample heading', ...commonProps, ...props }),
  )

const layout = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px08-layout',
  siteId: 'site-a',
  path: '/px08',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})

const storeBlock = (component: string, props: Doc, id = 'b1'): LayoutBlock =>
  ({ id, component, componentVersion: 1, props }) as LayoutBlock

const storeDocument = (blocks: LayoutBlock[]): PresentationDocument => ({
  version: 1,
  siteId: 'site-a',
  theme: { id: 'neutral-starter', version: '1.0.0' },
  template: { id: 'layout', version: '1.0.0' },
  surface: 'layout',
  slots: { main: blocks },
})

/* Store fixtures: a minimal in-memory Payload with the same
 * where-matching shape as the PX-04/PX-05 stores, plus find-call
 * counting (the query-cost proof) and sort honoring. */
type Doc = Record<string, any>

function matches(doc: Doc, where: any): boolean {
  if (!where) return true
  if (Array.isArray(where.and)) return where.and.every((w: any) => matches(doc, w))
  return Object.entries(where).every(([field, condition]) => {
    const raw = doc[field]
    const value = raw && typeof raw === 'object' && 'id' in raw ? raw.id : raw
    const c = condition as any
    if (c.equals !== undefined) return String(value ?? '') === String(c.equals)
    if (Array.isArray(c.in)) return c.in.map(String).includes(String(value ?? ''))
    return true
  })
}

function makeStore(options: { omit?: string[] } = {}) {
  const data: Record<string, Doc[]> = {
    content: [
      {
        id: 'c-beta',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Beta post',
        summary: 'Beta summary',
        canonicalPath: '/posts/beta',
        publishedAt: '2026-02-02T00:00:00.000Z',
        createdAt: '2026-02-01T00:00:00.000Z',
        tags: [{ name: 'News' }],
      },
      {
        id: 'c-alpha',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Alpha post',
        excerpt: 'Alpha excerpt',
        canonicalPath: '/posts/alpha',
        publishedAt: '2026-01-02T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        tags: [{ name: 'News' }, { name: 'Guides' }],
      },
      {
        id: 'c-note',
        site: 'site-a',
        contentType: 'note',
        status: 'published',
        visibility: 'public',
        title: 'A public note',
        canonicalPath: '/notes/one',
        createdAt: '2026-03-01T00:00:00.000Z',
      },
      {
        id: 'c-unlisted',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'unlisted',
        title: 'Unlisted post',
        canonicalPath: '/posts/unlisted',
        createdAt: '2026-04-01T00:00:00.000Z',
      },
      {
        id: 'c-gated',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Members deep dive',
        excerpt: 'The gated excerpt must never project.',
        requiredEntitlement: 'members',
        canonicalPath: '/posts/gated',
        createdAt: '2026-05-01T00:00:00.000Z',
      },
      {
        id: 'c-badpath',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Off-site path post',
        canonicalPath: '//evil.example/steal',
        createdAt: '2026-06-01T00:00:00.000Z',
      },
      {
        id: 'c-draft',
        site: 'site-a',
        contentType: 'article',
        status: 'draft',
        visibility: 'public',
        title: 'Draft post',
        excerpt: 'Draft excerpt must never project.',
        canonicalPath: '/posts/draft',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      {
        id: 'c-foreign',
        site: 'site-b',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Foreign post',
        canonicalPath: '/posts/foreign',
        createdAt: '2026-08-01T00:00:00.000Z',
      },
    ],
    events: [
      {
        id: 'e-1',
        site: 'site-a',
        status: 'published',
        visibility: 'public',
        title: 'Launch party',
        canonicalPath: '/events/launch',
        createdAt: '2026-02-15T00:00:00.000Z',
      },
    ],
    discussions: [
      {
        id: 'd-open',
        site: 'site-a',
        status: 'open',
        visibility: 'public',
        title: 'Open thread',
        canonicalPath: '/discussions/open',
        forum: { visibility: 'public', status: 'open' },
        createdAt: '2026-02-10T00:00:00.000Z',
      },
      {
        id: 'd-hidden-forum',
        site: 'site-a',
        status: 'open',
        visibility: 'public',
        title: 'Thread in a private forum',
        canonicalPath: '/discussions/hidden',
        forum: { visibility: 'private', status: 'open' },
        createdAt: '2026-02-11T00:00:00.000Z',
      },
    ],
    albums: [
      {
        id: 'album-1',
        site: 'site-a',
        kind: 'album',
        visibility: 'public',
        title: 'Field work',
        description: 'Photos from the field',
        canonicalPath: '/albums/field-work',
        createdAt: '2026-02-20T00:00:00.000Z',
        items: [],
      },
      {
        id: 'album-2',
        site: 'site-a',
        kind: 'album',
        visibility: 'members',
        title: 'Members album',
        description: 'Members only photos',
        canonicalPath: '/albums/members',
        createdAt: '2026-02-21T00:00:00.000Z',
        items: [],
      },
    ],
    'creator-projects': [
      {
        id: 'proj-1',
        site: 'site-a',
        canonicalPath: '/creator-projects/atlas',
        createdAt: '2026-02-25T00:00:00.000Z',
        portfolioPublished: {
          title: 'Atlas project',
          summary: 'A public project',
          visibility: 'public',
          cover: '',
          sections: [],
        },
      },
    ],
    products: [
      {
        id: 'prod-1',
        site: 'site-a',
        state: 'published',
        name: 'Field mug',
        slug: 'field-mug',
        canonicalPath: '/shop/field-mug',
        summary: 'A sturdy mug',
        featured: true,
        variants: [
          { sku: 'MUG-1', title: 'Standard', status: 'active', inventoryPolicy: 'untracked' },
        ],
        offers: [
          {
            offerId: 'off-1',
            version: 1,
            status: 'active',
            amountMinor: '1200',
            currency: 'USD',
            variantSku: 'MUG-1',
          },
        ],
      },
      {
        id: 'prod-2',
        site: 'site-a',
        state: 'published',
        name: 'Sold out print',
        slug: 'sold-out-print',
        canonicalPath: '/shop/sold-out-print',
        variants: [
          {
            sku: 'PRT-1',
            title: 'A3',
            status: 'active',
            inventoryPolicy: 'tracked',
            inventoryQuantity: 0,
          },
        ],
        offers: [
          {
            offerId: 'off-2',
            version: 1,
            status: 'active',
            amountMinor: '4500',
            currency: 'USD',
            variantSku: 'PRT-1',
          },
        ],
      },
      {
        id: 'prod-3',
        site: 'site-a',
        state: 'published',
        name: 'Priceless wonder',
        slug: 'priceless-wonder',
        canonicalPath: '/shop/priceless-wonder',
        variants: [],
        offers: [],
      },
      {
        id: 'prod-draft',
        site: 'site-a',
        state: 'draft',
        name: 'Draft product',
        slug: 'draft-product',
        canonicalPath: '/shop/draft-product',
        variants: [],
        offers: [],
      },
    ],
  }
  const calls: Record<string, number> = {}
  const collections: Record<string, unknown> = {}
  for (const slug of Object.keys(data)) if (!options.omit?.includes(slug)) collections[slug] = {}
  const payload: any = {
    collections,
    find: async ({ collection, where, limit, sort }: any) => {
      calls[collection] = (calls[collection] ?? 0) + 1
      let docs = (data[collection] ?? []).filter((doc) => matches(doc, where))
      if (typeof sort === 'string') {
        const field = sort.replace(/^-/, '')
        const direction = sort.startsWith('-') ? -1 : 1
        docs = [...docs].sort(
          (a, b) => String(a[field] ?? '').localeCompare(String(b[field] ?? '')) * direction,
        )
      }
      return { docs: typeof limit === 'number' ? docs.slice(0, limit) : docs }
    },
    findByID: async ({ collection, id }: any) => {
      const doc = (data[collection] ?? []).find((entry) => String(entry.id) === String(id))
      if (!doc) throw new Error('not found')
      return doc
    },
  }
  return { payload, calls }
}

describe('PX-08 — the frozen vocabulary, re-validated at execution', () => {
  it('clamps limits into 1..24 and defaults an absent limit to 6', () => {
    expect(normalizeBoundedQuery({ collection: 'content', limit: 999 })?.limit).toBe(24)
    expect(normalizeBoundedQuery({ collection: 'content', limit: 0 })?.limit).toBe(6)
    expect(normalizeBoundedQuery({ collection: 'content' })?.limit).toBe(6)
    expect(normalizeBoundedQuery({ collection: 'content', limit: 3 })?.limit).toBe(3)
  })

  it('rejects collections outside the bounded set — products included', () => {
    expect(normalizeBoundedQuery({ collection: 'products' })).toBeNull()
    expect(normalizeBoundedQuery({ collection: 'media-assets' })).toBeNull()
    expect(normalizeBoundedQuery(null)).toBeNull()
    expect(normalizeBoundedQuery('content')).toBeNull()
  })

  it('clamps an unknown sort to newest and trims the tag', () => {
    expect(normalizeBoundedQuery({ collection: 'events', sort: 'random' })?.sort).toBe('newest')
    expect(normalizeBoundedQuery({ collection: 'events', sort: 'title' })?.sort).toBe('title')
    expect(normalizeBoundedQuery({ collection: 'events', tag: '  News ' })?.tag).toBe('News')
    expect(normalizeBoundedQuery({ collection: 'events', tag: '   ' })?.tag).toBeUndefined()
  })
})

describe('PX-08 — the list adapter: projection, permission filter, caps', () => {
  it('projects public items newest-first with the public fields only', async () => {
    const { payload } = makeStore()
    const outcome = await runPublicQuery(payload, 'site-a', {
      collection: 'content',
      limit: 10,
      sort: 'newest',
    })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items.map((item) => item.id)).toEqual(['c-note', 'c-beta', 'c-alpha'])
    const alpha = outcome.items.find((item) => item.id === 'c-alpha')!
    expect(alpha.href).toBe('/posts/alpha')
    expect(alpha.excerpt).toBe('Alpha excerpt')
    expect(alpha.dateISO).toBe('2026-01-02T00:00:00.000Z')
    expect(alpha.tags).toEqual(['News', 'Guides'])
    const beta = outcome.items.find((item) => item.id === 'c-beta')!
    expect(beta.excerpt).toBe('Beta summary')
  })

  it('drops drafts, unlisted, gated, bad-path and foreign rows even when the store returns them', async () => {
    // A deliberately unfiltered store: find ignores `where` entirely,
    // so only the adapter's in-memory permission filter can protect
    // the projection. This is the no-leak proof.
    const raw = makeStore()
    const unfiltered: any = {
      collections: raw.payload.collections,
      find: async ({ collection, limit, sort }: any) => {
        // Reach the raw rows by querying with no where at all.
        const res = await raw.payload.find({ collection, sort })
        return { docs: res.docs.slice(0, limit) }
      },
      findByID: raw.payload.findByID,
    }
    const outcome = await runPublicQuery(unfiltered, 'site-a', {
      collection: 'content',
      limit: 24,
      sort: 'newest',
    })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    const ids = outcome.items.map((item) => item.id)
    expect(ids).not.toContain('c-draft')
    expect(ids).not.toContain('c-unlisted')
    expect(ids).not.toContain('c-gated')
    expect(ids).not.toContain('c-badpath')
    expect(ids).not.toContain('c-foreign')
    expect(JSON.stringify(outcome.items)).not.toContain('gated excerpt')
    expect(JSON.stringify(outcome.items)).not.toContain('Draft excerpt')
  })

  it('applies the vocabulary tag filter (the legacy path silently ignored it)', async () => {
    const { payload } = makeStore()
    const outcome = await runPublicQuery(payload, 'site-a', {
      collection: 'content',
      limit: 10,
      sort: 'title',
      tag: 'news',
    })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items.map((item) => item.id)).toEqual(['c-alpha', 'c-beta'])
    const none = await runPublicQuery(payload, 'site-a', {
      collection: 'content',
      limit: 10,
      tag: 'no-such-tag',
    })
    expect(none.state).toBe('empty')
  })

  it('honors the hard result cap', async () => {
    const { payload } = makeStore()
    const outcome = await runPublicQuery(payload, 'site-a', {
      collection: 'content',
      limit: 2,
      sort: 'newest',
    })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items).toHaveLength(2)
  })

  it('drops discussions whose forum is not discoverable', async () => {
    const { payload } = makeStore()
    const outcome = await runPublicQuery(payload, 'site-a', {
      collection: 'discussions',
      limit: 10,
    })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items.map((item) => item.id)).toEqual(['d-open'])
  })

  it('resolves an out-of-vocabulary query to unavailable, never a throw', async () => {
    const { payload } = makeStore()
    const outcome = await runPublicQuery(payload, 'site-a', { collection: 'products', limit: 5 })
    expect(outcome.state).toBe('unavailable')
  })

  it('executes an identical query once per shared cache — the query-count proof', async () => {
    const { payload, calls } = makeStore()
    const cache = createQueryAdapterCache()
    const query = { collection: 'content', limit: 4, sort: 'newest' }
    const [first, second] = await Promise.all([
      runPublicQuery(payload, 'site-a', query, { cache }),
      runPublicQuery(payload, 'site-a', query, { cache }),
    ])
    expect(first).toBe(second)
    expect(calls.content).toBe(1)
    // A different query is a different find — the cache keys honestly.
    await runPublicQuery(payload, 'site-a', { ...query, limit: 5 }, { cache })
    expect(calls.content).toBe(2)
  })
})

describe('PX-08 — the item adapter: locked means title only', () => {
  it('projects a public item in full', async () => {
    const { payload } = makeStore()
    const outcome = await resolvePublicReference(payload, 'site-a', 'content', 'c-alpha')
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.item.href).toBe('/posts/alpha')
    expect(outcome.item.excerpt).toBe('Alpha excerpt')
  })

  it('projects a members-gated item locked — no href, no excerpt, no date', async () => {
    const { payload } = makeStore()
    const outcome = await resolvePublicReference(payload, 'site-a', 'content', 'c-gated')
    expect(outcome.state).toBe('locked')
    if (outcome.state !== 'locked') return
    expect(outcome.item).toEqual({ id: 'c-gated', title: 'Members deep dive', locked: true })
    const json = JSON.stringify(outcome.item)
    expect(json).not.toContain('/posts/gated')
    expect(json).not.toContain('gated excerpt')
    expect(json).not.toContain('2026')
  })

  it('confirms nothing for drafts, foreign records or missing ids', async () => {
    const { payload } = makeStore()
    expect((await resolvePublicReference(payload, 'site-a', 'content', 'c-draft')).state).toBe(
      'unavailable',
    )
    expect((await resolvePublicReference(payload, 'site-a', 'content', 'c-foreign')).state).toBe(
      'unavailable',
    )
    expect((await resolvePublicReference(payload, 'site-a', 'content', 'missing')).state).toBe(
      'unavailable',
    )
    expect((await resolvePublicReference(payload, 'site-a', 'products', 'prod-1')).state).toBe(
      'unavailable',
    )
  })
})

describe('PX-08 — hydration: legacy parity and the new query list', () => {
  it('keeps the article restriction on article-list while query-list sees every public content row', async () => {
    const { payload } = makeStore()
    const document = storeDocument([
      storeBlock(
        'publisher.article-list',
        { query: { collection: 'content', limit: 10, sort: 'newest' } },
        'articles',
      ),
      storeBlock(
        'publisher.query-list',
        { query: { collection: 'content', limit: 10, sort: 'newest' } },
        'everything',
      ),
    ])
    const hydrated = await hydratePublicQueries(payload, document)
    const articleResults = hydrated.slots.main![0].props.queryResults as any[]
    expect(articleResults.map((item) => item.id)).toEqual(['c-beta', 'c-alpha'])
    const queryResults = hydrated.slots.main![1].props.queryResults as any[]
    expect(queryResults.map((item) => item.id)).toEqual(['c-note', 'c-beta', 'c-alpha'])
  })

  it('shares one find between two blocks carrying the identical query', async () => {
    const { payload, calls } = makeStore()
    const query = { collection: 'events', limit: 6, sort: 'newest' }
    const document = storeDocument([
      storeBlock('publisher.event-list', { query }, 'events-1'),
      storeBlock('publisher.query-list', { query }, 'events-2'),
    ])
    await hydratePublicQueries(payload, document)
    expect(calls.events).toBe(1)
  })

  it('marks an out-of-vocabulary component query unavailable with its reason', async () => {
    const { payload } = makeStore()
    const document = storeDocument([
      storeBlock('publisher.query-list', { query: { collection: 'products', limit: 4 } }, 'q'),
    ])
    const hydrated = await hydratePublicQueries(payload, document)
    expect(hydrated.slots.main![0].props.queryResults).toEqual([])
    expect(String(hydrated.slots.main![0].props.queryUnavailable)).toContain(
      'outside the supported public collections',
    )
  })
})

describe('PX-08 — bindings execute (they were validated but ran nowhere)', () => {
  const queryBinding = {
    kind: 'query',
    query: { collection: 'content', limit: 2, sort: 'newest' },
  } as unknown as LayoutBlock['binding']

  it('resolves a query binding through the adapter onto the block', async () => {
    const { payload } = makeStore()
    const bound = { ...storeBlock('publisher.query-list', {}, 'bound'), binding: queryBinding }
    const hydrated = await hydratePublicComposition(payload, storeDocument([bound]))
    const results = hydrated.slots.main![0].props.bindingResults as any[]
    expect(results.map((item) => item.id)).toEqual(['c-note', 'c-beta'])
  })

  it('resolves bindings on container slot children, not just top-level blocks', async () => {
    const { payload } = makeStore()
    const child = { ...storeBlock('publisher.query-list', {}, 'child'), binding: queryBinding }
    const container = storeBlock('publisher.stack', { children: [child] }, 'stack')
    const hydrated = await hydratePublicComposition(payload, storeDocument([container]))
    const children = hydrated.slots.main![0].props.children as any[]
    const results = children[0].props.bindingResults as any[]
    expect(results.map((item) => item.id)).toEqual(['c-note', 'c-beta'])
  })

  it('shares one find between two blocks carrying the identical binding', async () => {
    const { payload, calls } = makeStore()
    const first = { ...storeBlock('publisher.query-list', {}, 'one'), binding: queryBinding }
    const second = { ...storeBlock('publisher.query-list', {}, 'two'), binding: queryBinding }
    await hydratePublicComposition(payload, storeDocument([first, second]))
    expect(calls.content).toBe(1)
  })

  it('projects a same-site reference binding and refuses a foreign one', async () => {
    const { payload } = makeStore()
    const own = {
      ...storeBlock('publisher.query-item', {}, 'own'),
      binding: {
        kind: 'reference',
        reference: { id: 'c-alpha', siteId: 'site-a', label: 'Alpha post', href: '/posts/alpha' },
      } as unknown as LayoutBlock['binding'],
    }
    const foreign = {
      ...storeBlock('publisher.query-item', {}, 'foreign'),
      binding: {
        kind: 'reference',
        reference: {
          id: 'c-foreign',
          siteId: 'site-b',
          label: 'Foreign post',
          href: '/posts/foreign',
        },
      } as unknown as LayoutBlock['binding'],
    }
    const hydrated = await hydratePublicComposition(payload, storeDocument([own, foreign]))
    expect(hydrated.slots.main![0].props.bindingItem).toEqual({
      id: 'c-alpha',
      title: 'Alpha post',
      href: '/posts/alpha',
    })
    expect(String(hydrated.slots.main![1].props.bindingUnavailable)).toContain('another site')
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('Alpha post')
    expect(html).not.toContain('/posts/foreign')
  })
})

describe('PX-08 — the query-item resolver', () => {
  it('resolves the block reference through the item adapter, lock included', async () => {
    const { payload } = makeStore()
    const document = storeDocument([
      storeBlock(
        'publisher.query-item',
        {
          reference: { id: 'c-gated', siteId: 'site-a', label: 'Members deep dive' },
          collection: 'content',
        },
        'gated',
      ),
      storeBlock(
        'publisher.query-item',
        {
          reference: { id: 'c-draft', siteId: 'site-a', label: 'Draft post' },
          collection: 'content',
        },
        'draft',
      ),
    ])
    const hydrated = await hydratePublicComposition(payload, document)
    const locked = hydrated.slots.main![0].props.queryItem as any
    expect(locked).toEqual({ id: 'c-gated', title: 'Members deep dive', locked: true })
    expect(String(hydrated.slots.main![1].props.queryItemUnavailable)).toContain('not published')
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('Members only')
    expect(html).not.toContain('/posts/gated')
    expect(html).not.toContain('gated excerpt')
    expect(html).not.toContain('Draft post')
  })
})

describe('PX-08 — query list and item rendering states', () => {
  const items = [
    { id: '1', title: 'Alpha post', href: '/posts/alpha', tags: ['News', 'Guides'] },
    { id: '2', title: 'Beta post', href: '/posts/beta', tags: ['News'] },
  ]

  it('renders results as a list with links, and as a grid on request', () => {
    const list = render('publisher.query-list', { queryResults: items })
    expect(list).toContain('rg-query-list')
    expect(list).toContain('href="/posts/alpha"')
    expect(list).toContain('data-filter-item')
    const grid = render('publisher.query-list', { queryResults: items, layout: 'grid' })
    expect(grid).toContain('rg-query-grid')
  })

  it('prefers binding results over the query prop results', () => {
    const html = render('publisher.query-list', {
      queryResults: items,
      bindingResults: [{ id: '9', title: 'Bound story', href: '/posts/bound' }],
    })
    expect(html).toContain('Bound story')
    expect(html).not.toContain('Alpha post')
  })

  it('renders the honest empty and unavailable states, and labels the unhydrated state as sample', () => {
    expect(render('publisher.query-list', { queryResults: [] })).toContain('data-query-empty')
    expect(
      render('publisher.query-list', { queryResults: [], emptyMessage: 'No stories yet.' }),
    ).toContain('No stories yet.')
    expect(render('publisher.query-list', { queryUnavailable: 'Nope.' })).toContain(
      'data-query-unavailable',
    )
    expect(render('publisher.query-list', {})).toContain('data-query-state="sample"')
    expect(render('publisher.query-list', { bindingUnavailable: 'Bound away.' })).toContain(
      'Bound away.',
    )
  })

  it('renders tag filter chips only when filtering is on and tags differ', () => {
    const filtered = render('publisher.query-list', { queryResults: items, filter: 'tags' })
    expect(filtered).toContain('rg-query-chip')
    expect(filtered).toContain('Guides')
    const plain = render('publisher.query-list', { queryResults: items })
    expect(plain).not.toContain('rg-query-chip')
  })

  it('renders a locked query item with no link and an unavailable item with its reason', () => {
    const locked = render('publisher.query-item', {
      queryItem: { id: 'c-gated', title: 'Members deep dive', locked: true },
    })
    expect(locked).toContain('Members only')
    // No anchor element anywhere (the <article> wrapper is not a link).
    expect(locked).not.toMatch(/<a[\s>]/)
    expect(
      render('publisher.query-item', {
        queryItemUnavailable: 'The selected item is not published.',
      }),
    ).toContain('data-query-unavailable')
  })
})

describe('PX-08 — the filter island filters the rendered set, fetching nothing', () => {
  it('toggles item visibility by chip, with an All reset', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <QueryFilter label="Filter by tag" filters={['News', 'Guides']}>
          <ul>
            <li data-filter-item data-filter-values="News|Guides">
              Alpha
            </li>
            <li data-filter-item data-filter-values="News">
              Beta
            </li>
          </ul>
        </QueryFilter>,
      )
    })
    const chips = Array.from(container.querySelectorAll<HTMLButtonElement>('.rg-query-chip'))
    expect(chips.map((chip) => chip.textContent)).toEqual(['All', 'News', 'Guides'])
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-filter-item]'))
    await act(async () => {
      chips[2].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(rows.map((row) => row.hidden)).toEqual([false, true])
    expect(chips[2].getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.rg-query-filter-status')?.textContent).toContain(
      'Showing 1 of 2 items.',
    )
    await act(async () => {
      chips[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(rows.map((row) => row.hidden)).toEqual([false, false])
    await act(async () => root.unmount())
  })
})

describe('PX-08 — the commerce adapter and product carousel (PX-05 filed forward)', () => {
  it('projects published products with the catalog price and availability rules', async () => {
    const { payload } = makeStore()
    const outcome = await runProductQuery(payload, 'site-a', { limit: 10 })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items.map((item) => item.id)).toEqual(['prod-1', 'prod-2', 'prod-3'])
    expect(outcome.items[0].price).toBe(formatMinorMoney('1200', 'USD'))
    expect(outcome.items[0].available).toBe(true)
    expect(outcome.items[1].price).toBe(formatMinorMoney('4500', 'USD'))
    expect(outcome.items[1].available).toBe(false)
    // No active offer: the honest string, never an invented price.
    expect(outcome.items[2].price).toBe('Price unavailable')
  })

  it('honors the featured-only rule', async () => {
    const { payload } = makeStore()
    const outcome = await runProductQuery(payload, 'site-a', { featuredOnly: true })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items.map((item) => item.id)).toEqual(['prod-1'])
  })

  it('resolves unavailable when the catalog is not registered on the install', async () => {
    const { payload } = makeStore({ omit: ['products'] })
    const outcome = await runProductQuery(payload, 'site-a', {})
    expect(outcome.state).toBe('unavailable')
  })

  it('hydrates and renders the carousel with prices and availability', async () => {
    const { payload } = makeStore()
    const document = storeDocument([
      storeBlock('commerce.product-carousel', { limit: 10 }, 'products'),
    ])
    const hydrated = await hydratePublicComposition(payload, document)
    const slides = hydrated.slots.main![0].props.productSlides as any[]
    expect(slides).toHaveLength(3)
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('Field mug')
    expect(html).toContain(formatMinorMoney('1200', 'USD'))
    expect(html).toContain('Sold out print')
    expect(html).toContain('Unavailable')
    expect(html).not.toContain('Draft product')
  })

  it('renders the empty and unavailable states honestly', () => {
    expect(render('commerce.product-carousel', { productSlides: [] })).toContain(
      'data-products-empty',
    )
    expect(
      render('commerce.product-carousel', { productsUnavailable: 'No catalog here.' }),
    ).toContain('data-products-unavailable')
  })
})

describe('PX-08 — the portfolio adapter and grid (PX-05 filed forward)', () => {
  it('projects public albums and projects, and excludes members pages entirely', async () => {
    const { payload } = makeStore()
    const outcome = await runPortfolioQuery(payload, 'site-a', { limit: 10 })
    expect(outcome.state).toBe('ok')
    if (outcome.state !== 'ok') return
    expect(outcome.items.map((item) => item.id)).toEqual(['proj-1', 'album-1'])
    expect(outcome.items[0].kind).toBe('project')
    expect(outcome.items[0].href).toBe('/creator-projects/atlas')
    expect(outcome.items[1].kind).toBe('album')
    expect(outcome.items[1].summary).toBe('Photos from the field')
    expect(JSON.stringify(outcome.items)).not.toContain('Members album')
  })

  it('hydrates and renders the grid with kind filter chips', async () => {
    const { payload } = makeStore()
    const document = storeDocument([
      storeBlock('publisher.portfolio-grid', { limit: 10, filter: 'kind' }, 'portfolio'),
    ])
    const hydrated = await hydratePublicComposition(payload, document)
    const entries = hydrated.slots.main![0].props.portfolioItems as any[]
    expect(entries).toHaveLength(2)
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('rg-portfolio-grid')
    expect(html).toContain('Atlas project')
    expect(html).toContain('Field work')
    expect(html).toContain('rg-query-chip')
    expect(html).not.toContain('Members album')
  })

  it('renders the empty state honestly', () => {
    expect(render('publisher.portfolio-grid', { portfolioItems: [] })).toContain(
      'data-portfolio-empty',
    )
  })
})

describe('PX-08 — registry and lifecycle', () => {
  const NEW_COMPONENTS = [
    'publisher.query-list',
    'publisher.query-item',
    'commerce.product-carousel',
    'publisher.portfolio-grid',
  ]

  it('registers the query kit with typed fields and fallbacks', () => {
    for (const id of NEW_COMPONENTS) {
      const definition = starterComponents[id]
      expect(definition, id).toBeTruthy()
      expect(definition.version).toBe(1)
      expect(Object.keys(definition.fields).length).toBeGreaterThan(3)
      expect(typeof definition.render).toBe('function')
      expect(typeof definition.fallback).toBe('function')
    }
    expect(starterComponents['commerce.product-carousel'].requiresModules).toEqual(['commerce'])
    // PX-08's four take the registry 80 -> 84; the composed PX-07..09
    // tranche also carries PX-07's five and PX-09's two: 91 total.
    // EXTENSION-PRO A07 registers one further core component,
    // `extension.contribution` (the plugin-UI layout block): 92 total.
    // (Count updated in EXTENSION-PRO A10 with this reason recorded.)
    expect(Object.keys(starterComponents)).toHaveLength(92)
  })

  it('validates and renders the query kit through the page-builder lifecycle', () => {
    // Commerce blocks carry no common title/style fields (the RC4-03
    // no-heading discipline the existing commerce family follows), so
    // the generic helper's common prop set does not apply to it.
    const carousel = block('commerce.product-carousel', {}, 'pc')
    carousel.props = { variant: 'default', limit: 8 }
    const page = layout([
      block('publisher.query-list', {
        query: { collection: 'content', limit: 6, sort: 'newest' },
      }),
      block('publisher.query-item', { collection: 'content' }, 'qi'),
      block('publisher.portfolio-grid', { limit: 12 }, 'pg'),
      carousel,
    ])
    expect(validateLayout(page).errors).toEqual([])
    const html = renderToStaticMarkup(renderLayout(page, 'all'))
    expect(html).toContain('data-query-state="sample"')
  })
})
