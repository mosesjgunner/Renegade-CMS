/**
 * SITE-02 PX-07 integration: the navigation blocks live in the
 * existing global-region machinery end to end — a global header
 * layout carrying publisher.header-nav + publisher.sticky-bar
 * validates, publishes to a snapshot whose document addresses the
 * header slot, renders through the public snapshot renderer, and
 * survives edit + rollbackLayout(publish: true) with the rendered
 * output restored byte-for-byte.
 *
 * Dedicated database (px07_release_acceptance) so parallel lanes do
 * not contend on the shared acceptance DB.
 */
import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { renderPresentation } from '@/modules/presentation/document'
import type { PresentationDocument } from '@/modules/presentation/contracts'
import { resolveTheme } from '@/modules/presentation/registry'
import { rollbackLayout } from '@/modules/presentation/composition'
import {
  renderLayout,
  validateLayout,
  type LayoutBlock,
  type PageLayout,
} from '@/modules/public/page-builder'

process.env.DATABASE_URI =
  process.env.DATABASE_URI?.replace(/\/[^/]+$/, '/px07_release_acceptance') ??
  'postgres://renegade:renegade-local-dev@127.0.0.1:5432/px07_release_acceptance'

const { default: config } = await import('@/payload.config')
const { getPayload } = await import('payload')

const payload = await getPayload({ config })

let siteId = ''

beforeAll(async () => {
  const existing = await payload.find({
    collection: 'sites',
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs[0]) {
    siteId = String(existing.docs[0].id)
    return
  }
  const site = await payload.create({
    collection: 'sites',
    overrideAccess: true,
    data: {
      name: 'PX-07 Integration Site',
      slug: `px07-${randomUUID().slice(0, 6)}`,
      status: 'active',
    } as never,
  })
  siteId = String(site.id)
})

afterAll(async () => {
  await (payload as unknown as { destroy?: () => Promise<void> }).destroy?.()
})

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
  variant: 'default',
}

const ref = (id: string, href: string, label: string) => ({ id, siteId, href, label })

const headerBlocks = (brandLabel: string): LayoutBlock[] =>
  [
    {
      id: 'px07-header-nav',
      component: 'publisher.header-nav',
      componentVersion: 1,
      props: {
        ...commonProps,
        brandLink: ref('brand', '/', brandLabel),
        item1Link: ref('articles', '/articles', 'Articles'),
        item1Child1Link: ref('latest', '/articles/latest', 'Latest'),
        item2Link: ref('about', '/about', 'About'),
        ctaLink: ref('subscribe', '/subscribe', 'Subscribe'),
        sticky: 'sticky',
      },
    },
    {
      id: 'px07-sticky-bar',
      component: 'publisher.sticky-bar',
      componentVersion: 1,
      props: {
        ...commonProps,
        message: 'Submissions are open.',
        link: ref('submit', '/submit', 'Submit'),
        dismissible: true,
      },
    },
  ] as LayoutBlock[]

const asLayout = (stored: Record<string, unknown>, blocks: LayoutBlock[]): PageLayout =>
  ({
    version: 1,
    id: String(stored.id),
    siteId,
    path: String(stored.path),
    status: 'draft',
    themeId: 'neutral-starter',
    surface: 'global',
    slot: 'header',
    blocks,
    unknownBlocks: [],
    revision: Number(stored.revision ?? 1),
  }) as PageLayout

describe('SITE-02 PX-07 navigation integration — global header lifecycle', () => {
  it('global header layout publishes to a header-slot snapshot and renders', async () => {
    const v1 = headerBlocks('Renegade')
    const created = (await payload.create({
      collection: 'page-layouts',
      overrideAccess: true,
      data: {
        site: siteId,
        name: 'PX-07 Global Header',
        path: `/px07-header-${randomUUID().slice(0, 6)}`,
        themeId: 'neutral-starter',
        surface: 'global',
        slot: 'header',
        layoutVersion: 1,
        status: 'draft',
        visibility: 'public',
        blocks: v1,
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [
          { revision: 1, blocks: v1, action: 'created', savedAt: new Date().toISOString() },
        ],
      },
    } as never)) as any

    const stored = (await payload.findByID({
      collection: 'page-layouts',
      id: created.id,
      overrideAccess: true,
    })) as any
    expect(validateLayout(asLayout(stored, stored.blocks as LayoutBlock[])).errors).toEqual([])

    const published = (await payload.update({
      collection: 'page-layouts',
      id: created.id,
      overrideAccess: true,
      context: { publishPresentation: true },
      data: { status: 'published', publishedRevision: 1 },
    } as never)) as any
    expect(published.status).toBe('published')

    const snapshot = published.publishedPresentation as {
      document: PresentationDocument
    }
    expect(snapshot).toBeTruthy()
    const headerSlot = snapshot.document.slots.header ?? []
    expect(headerSlot.map((b) => b.id)).toEqual(['px07-header-nav', 'px07-sticky-bar'])

    // The public path: layout.tsx re-homes the slot into `main` and
    // hands the document to renderPresentation.
    const theme = resolveTheme('neutral-starter')
    const document: PresentationDocument = {
      ...snapshot.document,
      slots: { main: headerSlot },
    }
    const html = renderToStaticMarkup(renderPresentation(document, theme))
    expect(html).toContain('rg-header-nav')
    expect(html).toContain('<a class="rg-header-nav-brand" href="/">Renegade</a>')
    expect(html).toContain('data-sticky="sticky"')
    expect(html).toContain('rg-sticky-bar')
    expect(html).toContain('Submissions are open.')

    // Edit the region, then roll back with publish: the restored
    // revision re-snapshots and the public render is restored.
    const v2 = headerBlocks('Renegade EDITED')
    await payload.update({
      collection: 'page-layouts',
      id: created.id,
      overrideAccess: true,
      data: {
        blocks: v2,
        revision: 2,
        revisionHistory: [
          { revision: 1, blocks: v1, action: 'created', savedAt: new Date().toISOString() },
          { revision: 2, blocks: v2, action: 'updated', savedAt: new Date().toISOString() },
        ],
      },
    } as never)

    const rolledBack = await rollbackLayout(payload, {
      layoutId: String(created.id),
      targetRevision: 1,
      publish: true,
    })
    expect(rolledBack.revision).toBe(3)
    expect(rolledBack.blocks).toEqual(v1)

    const afterRollback = (await payload.findByID({
      collection: 'page-layouts',
      id: created.id,
      overrideAccess: true,
    })) as any
    const restoredSnapshot = afterRollback.publishedPresentation as {
      document: PresentationDocument
    }
    const restoredDocument: PresentationDocument = {
      ...restoredSnapshot.document,
      slots: { main: restoredSnapshot.document.slots.header ?? [] },
    }
    const restoredHtml = renderToStaticMarkup(renderPresentation(restoredDocument, theme))
    expect(restoredHtml).toBe(html)

    // And the restored blocks render through the draft-side renderer
    // (renderLayout renders a layout's main slot; the region blocks
    // are slot-agnostic block renders).
    const draftHtml = renderToStaticMarkup(
      renderLayout({ ...asLayout(afterRollback, v1), surface: 'page', slot: 'main' }, 'all'),
    )
    expect(draftHtml).toContain('rg-header-nav')
    expect(draftHtml).toContain('>Renegade</a>')
  })
})
