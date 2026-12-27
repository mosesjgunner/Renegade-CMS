/**
 * SITE-04 CE-04 — defect-fix regressions. Each defect was filed by
 * the CE-04 destructive battery (docs/v1/site/evidence/SITE-04-CE-04/
 * RESULT.md) and is proven fixed here at unit level; the battery's
 * own tripwires (the D10 browser legs and the D08 integration pin)
 * were additionally re-run against this tree — see FIXES.md for how
 * each was run and what it showed.
 *
 * CE04-03 — query blocks nested in container children never executed.
 * CE04-01 — deleted media asset left a dead /media/<id> on the page.
 * CE04-02 — sticky header-nav defeated by its own kitShell section.
 * CE04-04 — long unbroken strings overflowed pages horizontally.
 */
// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { PresentationDocument } from '@/modules/presentation/contracts'
import { renderPresentation } from '@/modules/presentation/document'
import {
  hydratePublicComposition,
  hydratePublicQueries,
} from '@/modules/presentation/public-queries'
import { resolveTheme } from '@/modules/presentation/registry'
import { starterComponents } from '@/modules/presentation/themes/components'
import type { LayoutBlock } from '@/modules/public/page-builder'

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}

type Doc = Record<string, any>

const storeBlock = (component: string, props: Doc, id = 'b1'): LayoutBlock =>
  ({ id, component, componentVersion: 1, props }) as LayoutBlock

const storeDocument = (blocks: LayoutBlock[]): PresentationDocument => {
  const theme = resolveTheme('neutral-starter')
  return {
    version: 1,
    siteId: 'site-a',
    contentId: 'page-1',
    theme: { id: theme.id, version: theme.version },
    template: { id: 'layout', version: '1.0.0' },
    surface: 'layout',
    slot: 'main',
    blocks,
    unknownBlocks: [],
    revision: 1,
    slots: { main: blocks },
  } as unknown as PresentationDocument
}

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

/* Minimal in-memory Payload: the content store the query adapter
 * reads, a media-assets store the image resolver checks, and find-call
 * counting (the no-N+1 proof). */
function makeStore() {
  const data: Record<string, Doc[]> = {
    content: [
      {
        id: 'c-one',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Nested story one',
        canonicalPath: '/posts/one',
        publishedAt: '2026-02-02T00:00:00.000Z',
        createdAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: 'c-two',
        site: 'site-a',
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        title: 'Nested story two',
        canonicalPath: '/posts/two',
        publishedAt: '2026-01-02T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    'media-assets': [
      {
        id: 'a5510000-1111-4222-8333-444444444444',
        site: 'site-a',
        kind: 'image',
        title: 'Live asset',
        width: 1200,
        height: 800,
      },
      { id: 'asset-foreign', site: 'site-b', kind: 'image', title: 'Foreign asset' },
    ],
  }
  const calls: Record<string, number> = {}
  const payload: any = {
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

const query = { collection: 'content', limit: 6, sort: 'newest' }

describe('CE04-03 — query blocks nested in containers execute their query', () => {
  it('resolves a query-list nested inside a section', async () => {
    const { payload } = makeStore()
    const nested = storeBlock('publisher.query-list', { query }, 'nested-list')
    const section = storeBlock('publisher.section', { children: [nested] }, 'section')
    const hydrated = await hydratePublicQueries(payload, storeDocument([section]))
    const children = hydrated.slots.main![0].props.children as LayoutBlock[]
    const results = children[0].props.queryResults as any[]
    expect(results.map((item) => item.id)).toEqual(['c-one', 'c-two'])
  })

  it('resolves a content-carousel nested inside a section', async () => {
    const { payload } = makeStore()
    const nested = storeBlock('publisher.content-carousel', { query }, 'nested-carousel')
    const section = storeBlock('publisher.section', { children: [nested] }, 'section')
    const hydrated = await hydratePublicQueries(payload, storeDocument([section]))
    const children = hydrated.slots.main![0].props.children as LayoutBlock[]
    const results = children[0].props.queryResults as any[]
    expect(results.map((item) => item.id)).toEqual(['c-one', 'c-two'])
  })

  it('shares one find between a top-level and a nested identical query (no N+1)', async () => {
    const { payload, calls } = makeStore()
    const top = storeBlock('publisher.query-list', { query }, 'top-list')
    const nested = storeBlock('publisher.query-list', { query }, 'nested-list')
    const section = storeBlock('publisher.section', { children: [nested] }, 'section')
    await hydratePublicQueries(payload, storeDocument([top, section]))
    expect(calls.content).toBe(1)
  })

  it('keeps PX-08 discipline nested: an out-of-vocabulary query is unavailable, never thrown', async () => {
    const { payload } = makeStore()
    const nested = storeBlock(
      'publisher.query-list',
      { query: { collection: 'products', limit: 4 } },
      'nested-list',
    )
    const section = storeBlock('publisher.section', { children: [nested] }, 'section')
    const hydrated = await hydratePublicQueries(payload, storeDocument([section]))
    const children = hydrated.slots.main![0].props.children as LayoutBlock[]
    expect(children[0].props.queryResults).toEqual([])
    expect(String(children[0].props.queryUnavailable)).toContain(
      'outside the supported public collections',
    )
  })
})

describe('CE04-01 — a deleted media asset degrades the image block, never a dead <img>', () => {
  const imageBlock = (media: Doc): LayoutBlock =>
    storeBlock('publisher.image', { ...commonProps, title: 'Fix image', media }, 'image')

  it('marks a missing asset unavailable and renders the reason, not the dead URL', async () => {
    const { payload } = makeStore()
    const block = imageBlock({
      id: 'deadbeef-1111-4222-8333-444444444444',
      siteId: 'site-a',
      label: 'Gone',
      href: '/media/deadbeef-1111-4222-8333-444444444444',
    })
    const hydrated = await hydratePublicComposition(payload, storeDocument([block]))
    const resolved = hydrated.slots.main![0]
    expect(resolved.props.imageUnavailable).toBe(
      'The selected image is not available on this site.',
    )
    const html = renderToStaticMarkup(starterComponents['publisher.image'].render(resolved.props))
    expect(html).toContain('data-image-unavailable')
    expect(html).toContain('The selected image is not available on this site.')
    expect(html).not.toContain('/media/deadbeef-1111-4222-8333-444444444444')
  })

  it('marks a foreign-site asset unavailable without leaking it', async () => {
    const { payload } = makeStore()
    const block = imageBlock({
      id: 'asset-foreign',
      siteId: 'site-b',
      label: 'Foreign',
      href: '/media/asset-foreign',
    })
    const hydrated = await hydratePublicComposition(payload, storeDocument([block]))
    expect(hydrated.slots.main![0].props.imageUnavailable).toBe(
      'The selected image belongs to another site.',
    )
  })

  it('leaves a live asset untouched — the shipped rendering still emits its media', async () => {
    const { payload } = makeStore()
    const block = imageBlock({
      id: 'a5510000-1111-4222-8333-444444444444',
      siteId: 'site-a',
      label: 'Live',
      href: '/media/a5510000-1111-4222-8333-444444444444',
    })
    const hydrated = await hydratePublicComposition(payload, storeDocument([block]))
    const resolved = hydrated.slots.main![0]
    expect(resolved.props.imageUnavailable).toBeUndefined()
    const html = renderToStaticMarkup(starterComponents['publisher.image'].render(resolved.props))
    expect(html).toContain('/media/a5510000-1111-4222-8333-444444444444')
    expect(html).not.toContain('data-image-unavailable')
  })

  it('reserves canonical dimensions for hero and image with one site-scoped lookup', async () => {
    const { payload, calls } = makeStore()
    const media = {
      id: 'a5510000-1111-4222-8333-444444444444',
      siteId: 'site-a',
      label: 'Live',
      href: '/media/a5510000-1111-4222-8333-444444444444',
    }
    const hero = storeBlock('publisher.hero', { ...commonProps, title: 'Hero', media }, 'hero')
    const image = imageBlock(media)
    const original = storeDocument([hero, image])
    const hydrated = await hydratePublicComposition(payload, original)
    for (const block of hydrated.slots.main!) {
      expect(block.props.hydratedImageDimensions).toEqual({
        id: media.id,
        width: 1200,
        height: 800,
      })
      const html = renderToStaticMarkup(starterComponents[block.component].render(block.props))
      expect(html).toContain('width="1200"')
      expect(html).toContain('height="800"')
    }
    expect(calls['media-assets']).toBe(1)
    expect(original.slots.main![0].props.hydratedImageDimensions).toBeUndefined()
  })

  it('does not expose private or foreign image dimensions or accept a forged projection', async () => {
    const { payload } = makeStore()
    const find = payload.find
    payload.find = async (args: any) => {
      const result = await find(args)
      return {
        ...result,
        docs: result.docs.map((doc: Doc) => ({ ...doc, publicPolicy: 'private' })),
      }
    }
    const media = {
      id: 'a5510000-1111-4222-8333-444444444444',
      siteId: 'site-a',
      href: '/media/a5510000-1111-4222-8333-444444444444',
    }
    const hero = storeBlock(
      'publisher.hero',
      {
        ...commonProps,
        title: 'Hero',
        media,
        hydratedImageDimensions: { id: media.id, width: 999, height: 999 },
      },
      'hero',
    )
    const hydrated = await hydratePublicComposition(payload, storeDocument([hero]))
    const resolved = hydrated.slots.main![0]
    expect(resolved.props.hydratedImageDimensions).toBeUndefined()
    expect(
      renderToStaticMarkup(starterComponents['publisher.hero'].render(resolved.props)),
    ).not.toContain('<img')
  })

  it('leaves a block with no canonical media reference in its configuration state', async () => {
    const { payload } = makeStore()
    const block = imageBlock({ label: 'External', href: 'https://example.com/pic.png' })
    const hydrated = await hydratePublicComposition(payload, storeDocument([block]))
    expect(hydrated.slots.main![0].props.imageUnavailable).toBeUndefined()
  })
})

describe('CE04-02 — sticky placement lives on the header-nav section, not the trapped inner div', () => {
  const navProps = {
    ...commonProps,
    brandLink: { id: 'route:home', siteId: 'site-a', href: '/', label: 'Renegade' },
    item1Link: { id: 'route:articles', siteId: 'site-a', href: '/articles', label: 'Articles' },
  }

  it('puts data-sticky on the kitShell section and nowhere inside it', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.header-nav'].render({ ...navProps, sticky: 'sticky' }),
    )
    const sectionTag = html.match(/<section[^>]*>/)?.[0] ?? ''
    expect(sectionTag).toContain('data-component="publisher.header-nav"')
    expect(sectionTag).toContain('data-sticky="sticky"')
    const inner = html.slice(html.indexOf('rg-header-nav'))
    expect(inner).not.toContain('data-sticky')
  })

  it('omits the sticky contract entirely for static placement', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.header-nav'].render({ ...navProps }),
    )
    expect(html).not.toContain('data-sticky')
  })

  it('the stylesheet consumes the contract on the section selector', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    const ruleStart = css.indexOf("[data-component='publisher.header-nav'][data-sticky='sticky']")
    expect(ruleStart).toBeGreaterThan(-1)
    const rule = css.slice(ruleStart, css.indexOf('}', ruleStart))
    expect(rule).toContain('position: sticky')
    expect(rule).toContain('top: 0')
  })
})

describe('CE04-04 — body copy wraps long unbroken strings', () => {
  it('the [data-block] > p rule carries overflow-wrap: anywhere', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    const ruleStart = css.indexOf('[data-block] > p {')
    expect(ruleStart).toBeGreaterThan(-1)
    const rule = css.slice(ruleStart, css.indexOf('}', ruleStart))
    expect(rule).toContain('white-space: pre-wrap')
    expect(rule).toContain('overflow-wrap: anywhere')
  })
})

describe('CE04 fixes — the composed public render (document level)', () => {
  it('renders the nested query results and the image degradation together', async () => {
    const { payload } = makeStore()
    const nested = storeBlock('publisher.query-list', { query, title: 'Stories' }, 'nested-list')
    const section = storeBlock(
      'publisher.section',
      { ...commonProps, title: 'Section', children: [nested] },
      'section',
    )
    const image = storeBlock(
      'publisher.image',
      {
        ...commonProps,
        title: 'Fix image',
        media: {
          id: 'deadbeef-1111-4222-8333-444444444444',
          siteId: 'site-a',
          label: 'Gone',
          href: '/media/deadbeef-1111-4222-8333-444444444444',
        },
      },
      'image',
    )
    const document = storeDocument([section, image])
    const queried = await hydratePublicQueries(payload, document)
    const composed = await hydratePublicComposition(payload, queried)
    const html = renderToStaticMarkup(renderPresentation(composed, resolveTheme('neutral-starter')))
    expect(html).toContain('Nested story one')
    expect(html).toContain('The selected image is not available on this site.')
    expect(html).not.toContain('/media/deadbeef-1111-4222-8333-444444444444')
  })
})
