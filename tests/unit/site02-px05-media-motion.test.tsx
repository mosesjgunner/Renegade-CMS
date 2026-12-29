/**
 * SITE-02 PX-05 — media, motion and interaction demonstrations.
 *
 * The §8 PX-05 acceptance demonstrations as fixtures: the carousel
 * family exists (album carousel, content carousel, testimonial
 * carousel display) on CSS scroll-snap with server-rendered slides,
 * visible controls, dots, and keyboard operation; the gallery gains
 * masonry and a native-<dialog> lightbox; embeds render through the
 * click-to-load consent facade (no iframe, no third-party request,
 * until an explicit click swaps in the same sandboxed frame);
 * before/after compares through a native range input; the
 * background-media hero is bounded (closed height/overlay selects,
 * native-only video, poster-first); the logo strip marquees in CSS
 * with a static reduced-motion form; the playlist projects a show's
 * episodes under the episode page's own lock rule (a members-gated
 * episode's enclosure URL appears NOWHERE); and the motion CSS lives
 * only under `prefers-reduced-motion: no-preference`. The projected
 * playlist render is checked here (not in RC4-03) because
 * PodcastPlayer renders its own episode headings by design — the
 * same reason publisher.audio's projection is not in that suite.
 * See docs/v1/site/evidence/SITE-02-PX-05/RESULT.md.
 */
// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { PresentationDocument } from '@/modules/presentation/contracts'
import { EmbedFacade } from '@/modules/presentation/EmbedFacade'
import { renderPresentation } from '@/modules/presentation/document'
import { hydratePublicComposition } from '@/modules/presentation/public-queries'
import { resolveTheme } from '@/modules/presentation/registry'
import { starterComponents } from '@/modules/presentation/themes/components'
import {
  applyLayoutAction,
  migrateLayout,
  publishLayout,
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
  id: 'px05-layout',
  siteId: 'site-a',
  path: '/px05',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})

const ref = (id: string, label: string) => ({ id, siteId: 'site-a', label })

const galleryItems = [
  {
    media: { id: 'a1b2c3d4-1111-4222-8333-444455556666', altText: 'First alt' },
    caption: 'First caption',
    credits: 'Jane',
  },
  { media: { id: 'b2c3d4e5-2222-4333-8444-555566667777', altText: 'Second alt' } },
  { media: { id: 'c3d4e5f6-3333-4444-8555-666677778888', altText: 'Third alt' } },
]

const NEW_COMPONENTS = [
  'publisher.carousel',
  'publisher.content-carousel',
  'publisher.hero-media',
  'publisher.before-after',
  'publisher.logo-strip',
  'publisher.playlist',
  'publisher.download-card',
]

describe('PX-05 — registry', () => {
  it('registers the media/motion kit with typed fields and fallbacks', () => {
    for (const id of NEW_COMPONENTS) {
      const definition = starterComponents[id]
      expect(definition, id).toBeTruthy()
      expect(definition.version).toBe(1)
      expect(Object.keys(definition.fields).length).toBeGreaterThan(3)
      expect(typeof definition.render).toBe('function')
      expect(typeof definition.fallback).toBe('function')
    }
    expect(starterComponents['publisher.playlist'].requiresModules).toEqual(['media-studio'])
    expect(starterComponents['publisher.hero-media'].requiresModules).toEqual(['media-studio'])
    // The registry grew by exactly the PX-05 kit over the PX-04 shelf
    // (53 at the PX-00 base + 4 PX-03 primitives + 13 PX-04 kit + 7).
    // PX-06 adds tabs, accordion and timeline on top: 77 + 3 = 80.
    // PX-07 adds the five navigation surfaces (85), PX-08 adds
    // query-list, query-item, product-carousel and portfolio-grid (89),
    // and PX-09 adds the announcement bar and the popup: 91.
    // EXTENSION-PRO A07 then registers one core component of its own —
    // `extension.contribution`, the stable layout-block reference every
    // theme carries for plugin UI (components.tsx) — taking the true
    // registry total to 92. (Count updated in EXTENSION-PRO A10 with
    // this reason recorded; the PX tranche arithmetic above is
    // unchanged.)
    expect(Object.keys(starterComponents)).toHaveLength(92)
  })

  it('counts no social-embed component — the provider policy approves YouTube only', () => {
    for (const id of Object.keys(starterComponents))
      expect(id).not.toMatch(/social|twitter|instagram|facebook/)
  })
})

describe('PX-05 — carousel family', () => {
  it('renders every slide server-side with WAI slide semantics and visible controls', () => {
    const html = render('publisher.carousel', { galleryItems })
    expect(html).toContain('aria-roledescription="carousel"')
    expect(html).toContain('aria-roledescription="slide"')
    expect(html).toContain('aria-label="1 of 3"')
    expect(html).toContain('aria-label="3 of 3"')
    expect(html).toContain('First caption')
    expect(html).toContain('aria-label="Previous slide"')
    expect(html).toContain('aria-label="Next slide"')
    expect(html).toContain('aria-label="Go to slide 2 of 3"')
    // Autoplay is opt-in: no play/pause toggle is offered by default.
    expect(html).not.toContain('autoplay')
    expect(html).not.toContain('Pause autoplay')
  })

  it('offers the pause toggle only when autoplay is explicitly on', () => {
    const html = render('publisher.carousel', { galleryItems, autoplay: 'on' })
    expect(html).toContain('autoplay')
  })

  it('shows the gallery resolver reasons and configuration state honestly', () => {
    expect(render('publisher.carousel', { galleryUnavailable: 'gone' })).toContain('gone')
    const unconfigured = render('publisher.carousel', {})
    expect(unconfigured).toContain('Select an album to build this carousel.')
  })

  it('drives dots and arrow keys through the island', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const definition = starterComponents['publisher.carousel']
    await act(async () => {
      root.render(definition.render({ title: 'Gallery', ...commonProps, galleryItems }))
    })
    const track = container.querySelector('.rg-carousel-track') as HTMLElement
    expect(track).toBeTruthy()
    ;(track as unknown as { scrollTo: () => void }).scrollTo = () => undefined
    const dots = [...container.querySelectorAll('.rg-carousel-dot')]
    expect(dots).toHaveLength(3)
    expect(dots[0].getAttribute('aria-current')).toBe('true')
    await act(async () => {
      track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    const after = [...container.querySelectorAll('.rg-carousel-dot')]
    expect(after[1].getAttribute('aria-current')).toBe('true')
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it('renders query results as linked slides and falls back honestly when empty', () => {
    const html = render('publisher.content-carousel', {
      queryResults: [
        { id: 'r1', title: 'First story', href: '/first' },
        { id: 'r2', title: 'Second story', href: '/second' },
      ],
    })
    expect(html).toContain('href="/first"')
    expect(html).toContain('First story')
    expect(html).toContain('aria-label="2 of 2"')
    const empty = render('publisher.content-carousel', { body: 'Nothing yet.' })
    expect(empty).toContain('Nothing yet.')
    expect(empty).not.toContain('rg-carousel-track')
  })

  it('gives testimonials a carousel display while grid stays byte-stable in shape', () => {
    const props = {
      quote1: 'It just works.',
      author1: 'Jo Baker',
      quote2: 'Owned, not rented.',
      author2: 'Sam Lee',
    }
    const carousel = render('publisher.testimonials', { ...props, display: 'carousel' })
    expect(carousel).toContain('aria-roledescription="carousel"')
    expect(carousel).toContain('Jo Baker')
    expect(carousel).toContain('Sam Lee')
    const grid = render('publisher.testimonials', { ...props, display: 'grid' })
    expect(grid).toContain('data-display="grid"')
    expect(grid).not.toContain('rg-carousel-track')
  })
})

describe('PX-05 — gallery extensions', () => {
  it('adds masonry as a layout option', () => {
    const html = render('publisher.album-and-gallery', { galleryItems, galleryLayout: 'masonry' })
    expect(html).toContain('data-variant="masonry"')
  })

  it('keeps the shipped rendering untouched when the lightbox is off', () => {
    const plain = render('publisher.album-and-gallery', { galleryItems })
    expect(plain).not.toContain('data-lightbox')
    expect(plain).not.toContain('<dialog')
    expect(plain).not.toContain('rg-lightbox')
  })

  it('wraps images in lightbox triggers and ships the dialog when on', () => {
    const html = render('publisher.album-and-gallery', { galleryItems, lightbox: true })
    expect(html).toContain('data-lightbox')
    expect(html).toContain('data-caption="First caption — Jane"')
    expect(html).toContain('aria-label="Enlarge image: First caption"')
    expect(html).toContain('<dialog')
    expect(html).toContain('aria-label="Close lightbox"')
  })
})

describe('PX-05 — embed consent facade', () => {
  it('renders no iframe and no third-party request before a click', () => {
    const html = render('publisher.custom-embed', {
      embed: {
        url: 'https://www.youtube-nocookie.com/embed/abc123XYZ',
        title: 'Launch video',
        provider: 'youtube',
      },
    })
    expect(html).not.toContain('<iframe')
    expect(html).toContain('data-embed-src="https://www.youtube-nocookie.com/embed/abc123XYZ"')
    expect(html).toContain('Hosted by YouTube. Nothing is loaded from YouTube')
    expect(html).toContain('aria-label="Load the YouTube video: Launch video"')
  })

  it('applies the same facade to the embed kind of publisher.video', () => {
    const html = render('publisher.video', {
      videoProjection: {
        kind: 'embed',
        title: 'Launch video',
        embedUrl: 'https://www.youtube-nocookie.com/embed/abc123XYZ',
        provider: 'youtube',
      },
    })
    expect(html).not.toContain('<iframe')
    expect(html).toContain('data-embed-src="https://www.youtube-nocookie.com/embed/abc123XYZ"')
  })

  it('swaps in the identically-sandboxed iframe only after an explicit click', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <EmbedFacade
          src="https://www.youtube-nocookie.com/embed/abc123XYZ"
          title="Launch video"
          providerLabel="YouTube"
        />,
      )
    })
    expect(container.querySelector('iframe')).toBeNull()
    const button = container.querySelector('button') as HTMLButtonElement
    await act(async () => {
      button.click()
    })
    const iframe = container.querySelector('iframe') as HTMLIFrameElement
    expect(iframe).toBeTruthy()
    expect(iframe.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/abc123XYZ')
    expect(iframe.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-presentation',
    )
    expect(iframe.getAttribute('title')).toBe('Launch video')
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it('leaves native video on the shared player, unchanged', () => {
    const html = render('publisher.video', {
      videoProjection: {
        kind: 'native',
        title: 'Native launch',
        src: '/video-media/asset-1/baseline.mp4',
        captions: [],
      },
    })
    expect(html).toContain('<video')
    expect(html).not.toContain('data-embed-src')
  })
})

describe('PX-05 — before/after, hero-media, logo strip, download card', () => {
  const mediaRef = (id: string, label: string) => ({ href: `/media/${id}`, label })

  it('renders both images, the split, and a labelled native range control', () => {
    const html = render('publisher.before-after', {
      beforeMedia: mediaRef('a1b2c3d4-1111-4222-8333-444455556666', 'Before alt'),
      afterMedia: mediaRef('b2c3d4e5-2222-4333-8444-555566667777', 'After alt'),
      beforeLabel: 'Sketch',
      afterLabel: 'Finished',
      position: 25,
    })
    expect(html).toContain('type="range"')
    expect(html).toContain('clip-path:inset(0 75% 0 0)')
    expect(html).toContain('Comparison slider — 25% Sketch')
    expect(html).toContain('Sketch')
    expect(html).toContain('Finished')
  })

  it('asks for both images instead of faking a comparison', () => {
    const html = render('publisher.before-after', {
      beforeMedia: mediaRef('a1b2c3d4-1111-4222-8333-444455556666', 'Before alt'),
    })
    expect(html).toContain('Choose both a before and an after image')
    expect(html).not.toContain('type="range"')
  })

  it('renders the hero-media stage with closed height/overlay vocabulary and no video in SSR', () => {
    const html = render('publisher.hero-media', {
      media: mediaRef('a1b2c3d4-1111-4222-8333-444455556666', 'Hero alt'),
      height: 'fullscreen',
      overlay: 'strong',
      title: 'Big headline',
    })
    expect(html).toContain('data-height="fullscreen"')
    expect(html).toContain('data-overlay="strong"')
    expect(html).toContain('Big headline')
    expect(html).not.toContain('<video')
    expect(html).not.toContain('autoplay')
  })

  it('keeps the image background when the resolved video is an embed', () => {
    const html = render('publisher.hero-media', {
      media: mediaRef('a1b2c3d4-1111-4222-8333-444455556666', 'Hero alt'),
      videoProjection: {
        kind: 'embed',
        title: 'Embed',
        embedUrl: 'https://www.youtube-nocookie.com/embed/abc123XYZ',
        provider: 'youtube',
      },
    })
    expect(html).not.toContain('<video')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('youtube-nocookie')
  })

  it('marquees logos as a duplicated, pauseable track and stays static on request', () => {
    const logos = {
      logo1: { href: '/images/one.png', label: 'One' },
      logo2: { href: '/images/two.png', label: 'Two' },
    }
    const marquee = render('publisher.logo-strip', logos)
    expect(marquee).toContain('data-behavior="marquee"')
    expect(marquee.match(/rg-logo-item/g)?.length).toBe(4)
    expect(marquee).toContain('aria-hidden="true"')
    const still = render('publisher.logo-strip', { ...logos, behavior: 'static' })
    expect(still).toContain('data-behavior="static"')
    expect(still.match(/rg-logo-item/g)?.length).toBe(2)
    expect(render('publisher.logo-strip', {})).toContain('Add at least one logo image')
  })

  it('offers the canonical media URL as the download and never invents metadata', () => {
    const html = render('publisher.download-card', {
      media: mediaRef('a1b2c3d4-1111-4222-8333-444455556666', 'Press kit (PDF)'),
      buttonLabel: 'Get the press kit',
    })
    expect(html).toContain('href="/media/a1b2c3d4-1111-4222-8333-444455556666"')
    expect(html).toContain('download=""')
    expect(html).toContain('Press kit (PDF)')
    expect(html).toContain('Get the press kit')
    expect(render('publisher.download-card', {})).toContain('Select a file to offer')
  })
})

/* Resolver fixtures: a minimal in-memory Payload with the same
 * where-matching shape as the S2-06 store. */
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

function makeStore() {
  const showObject = { id: 'show-1', title: 'The Show', feedVisibility: 'public' }
  const data: Record<string, Doc[]> = {
    albums: [
      {
        id: 'album-1',
        site: 'site-a',
        visibility: 'public',
        title: 'Field work',
        kind: 'album',
        items: [{ media: 'media-1', displayOrder: 1, altText: 'Override alt', credits: 'Jane' }],
      },
    ],
    'media-assets': [
      {
        id: 'media-1',
        site: 'site-a',
        title: 'Sunset',
        kind: 'image',
        processingState: 'ready',
        altText: 'Asset alt',
        width: 800,
        height: 600,
        mimeType: 'image/jpeg',
      },
    ],
    'media-variants': [],
    'podcast-shows': [
      {
        id: 'show-1',
        site: 'site-a',
        title: 'The Show',
        visibility: 'public',
        status: 'published',
      },
      {
        id: 'show-2',
        site: 'site-b',
        title: 'Foreign show',
        visibility: 'public',
        status: 'published',
      },
    ],
    'podcast-episodes': [
      {
        id: 'ep-1',
        site: 'site-a',
        show: showObject,
        title: 'Open episode',
        visibility: 'public',
        status: 'published',
        audio: { id: 'audio-open', mimeType: 'audio/mpeg' },
        chapters: [{ title: 'Start', startTime: 0 }],
      },
      {
        id: 'ep-2',
        site: 'site-a',
        show: showObject,
        title: 'Members episode',
        visibility: 'public',
        status: 'published',
        membersOnly: true,
        audio: { id: 'audio-secret', mimeType: 'audio/mpeg' },
      },
      {
        id: 'ep-3',
        site: 'site-a',
        show: showObject,
        title: 'Silent episode',
        visibility: 'public',
        status: 'published',
      },
      {
        id: 'ep-4',
        site: 'site-a',
        show: showObject,
        title: 'Draft episode',
        visibility: 'public',
        status: 'draft',
        audio: { id: 'audio-draft', mimeType: 'audio/mpeg' },
      },
    ],
    videos: [
      {
        id: 'vid-1',
        site: 'site-a',
        title: 'Native launch',
        nativeMedia: true,
        availability: 'available',
        visibility: 'public',
        status: 'published',
        videoAsset: {
          id: 'asset-1',
          processingState: 'ready',
          outputs: [{ filename: 'baseline.mp4' }, { filename: 'poster.jpg' }],
        },
        captions: [],
      },
    ],
  }
  const payload: any = {
    collections: {},
    find: async ({ collection, where, limit }: any) => {
      const docs = (data[collection] ?? []).filter((doc) => matches(doc, where))
      return { docs: typeof limit === 'number' ? docs.slice(0, limit) : docs }
    },
    findByID: async ({ collection, id }: any) => {
      const doc = (data[collection] ?? []).find((entry) => String(entry.id) === String(id))
      if (!doc) throw new Error('not found')
      return doc
    },
  }
  return { payload }
}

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

describe('PX-05 — resolvers', () => {
  it('hydrates the carousel from its album exactly like the gallery', async () => {
    const { payload } = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      storeDocument([storeBlock('publisher.carousel', { album: ref('album-1', 'Field work') })]),
    )
    const items = hydrated.slots.main![0].props.galleryItems as any[]
    expect(items).toHaveLength(1)
    expect(items[0].media.altText).toBe('Override alt')
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('aria-roledescription="carousel"')
  })

  it('projects playlist episodes under the lock rule — the gated enclosure appears nowhere', async () => {
    const { payload } = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      storeDocument([storeBlock('publisher.playlist', { show: ref('show-1', 'The Show') })]),
    )
    const projection = hydrated.slots.main![0].props.playlistProjection as any
    expect(projection.title).toBe('The Show')
    // Open episode projects playable; members episode projects locked;
    // the silent (no audio) and draft episodes are not projected at all.
    expect(projection.episodes.map((e: any) => e.title)).toEqual([
      'Open episode',
      'Members episode',
    ])
    expect(projection.episodes[0].src).toBe('/media/audio-open')
    expect(projection.episodes[1].locked).toBe(true)
    expect(JSON.stringify(projection)).not.toContain('audio-secret')
    expect(JSON.stringify(projection)).not.toContain('audio-draft')
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('Members only')
    expect(html).not.toContain('audio-secret')
    expect(html).not.toContain('Draft episode')
  })

  it('denies a foreign show and reports it as unavailable', async () => {
    const { payload } = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      storeDocument([storeBlock('publisher.playlist', { show: ref('show-2', 'Foreign show') })]),
    )
    expect(hydrated.slots.main![0].props.playlistUnavailable).toContain(
      'not available on this site',
    )
  })

  it('resolves the hero-media background video through the media policy', async () => {
    const { payload } = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      storeDocument([storeBlock('publisher.hero-media', { video: ref('vid-1', 'Native launch') })]),
    )
    const projection = hydrated.slots.main![0].props.videoProjection as any
    expect(projection.kind).toBe('native')
    expect(projection.src).toBe('/video-media/asset-1/baseline.mp4')
    expect(projection.poster).toBe('/video-media/asset-1/poster.jpg')
  })
})

describe('PX-05 — §9.1 lifecycle for the media kit', () => {
  const mediaReference = (id: string, label: string) => ({
    id,
    siteId: 'site-a',
    label,
    href: `/media/${id}`,
  })
  const kitLayout = () =>
    layout([
      block('publisher.carousel', { album: ref('album-1', 'Field work') }, 'car-1'),
      block(
        'publisher.before-after',
        {
          beforeMedia: mediaReference('a1b2c3d4-1111-4222-8333-444455556666', 'Before'),
          afterMedia: mediaReference('b2c3d4e5-2222-4333-8444-555566667777', 'After'),
        },
        'ba-1',
      ),
      block(
        'publisher.logo-strip',
        { logo1: mediaReference('c3d4e5f6-3333-4444-8555-666677778888', 'One') },
        'logo-1',
      ),
      block(
        'publisher.download-card',
        { media: mediaReference('a1b2c3d4-1111-4222-8333-444455556666', 'Kit') },
        'dl-1',
      ),
      block(
        'publisher.hero-media',
        { media: mediaReference('b2c3d4e5-2222-4333-8444-555566667777', 'Hero') },
        'hero-1',
      ),
    ])

  it('validates, publishes, and renders the kit through the public path', () => {
    const draft = kitLayout()
    expect(validateLayout(draft).errors).toEqual([])
    const published = publishLayout(draft, ['layout:publish'])
    expect(published.status).toBe('published')
    const html = renderToStaticMarkup(renderLayout(published, 'all'))
    // The carousel's album hydrates on the public composition path;
    // in the bare layout render it shows its configuration state.
    expect(html).toContain('Carousel: Field work')
    expect(html).toContain('type="range"')
    expect(html).toContain('href="/media/a1b2c3d4-1111-4222-8333-444455556666"')
    expect(html).toContain('data-height="standard"')
  })

  it('duplicates without aliasing and round-trips through JSON + migration', () => {
    const original = kitLayout()
    const duplicated = applyLayoutAction(original, {
      type: 'duplicate',
      id: 'car-1',
      newId: 'car-2',
    })
    expect(duplicated.blocks.map((b) => b.id)).toEqual([
      'car-1',
      'car-2',
      'ba-1',
      'logo-1',
      'dl-1',
      'hero-1',
    ])
    expect(validateLayout(duplicated).errors).toEqual([])
    const revived = JSON.parse(JSON.stringify(duplicated)) as PageLayout
    expect(migrateLayout(revived).blocks).toEqual(duplicated.blocks)
  })
})

describe('PX-05 — starter.css motion rules are pinned to the reduced-motion contract', () => {
  it('declares animation only under no-preference and keeps the static fallbacks outside it', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    const section = css.slice(css.indexOf('Media, motion and interaction (SITE-02 PX-05)'))
    expect(section).toContain('scroll-snap-type: x mandatory')
    expect(section).toContain('.rg-lightbox')
    expect(section).toContain('@media (prefers-reduced-motion: no-preference)')
    const motionBlock = section.slice(
      section.indexOf('@media (prefers-reduced-motion: no-preference)'),
    )
    expect(motionBlock).toContain('@keyframes rg-marquee')
    expect(motionBlock).toContain('animation-play-state: paused')
    expect(motionBlock).toContain('[data-motion-pending')
    // The marquee keyframes exist nowhere outside the no-preference block.
    expect(section.indexOf('@keyframes rg-marquee')).toBeGreaterThan(
      section.indexOf('@media (prefers-reduced-motion: no-preference)'),
    )
    // The static logo row is the reduced-motion form, declared unconditionally.
    expect(section).toContain("[data-behavior='static'] .rg-logo-track")
  })
})
