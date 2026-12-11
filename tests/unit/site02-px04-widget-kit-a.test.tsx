/**
 * SITE-02 PX-04 — widget kit A demonstrations.
 *
 * The §8 PX-04 acceptance demonstrations as fixtures: the generic
 * factory shells PX-00 found (faq, comparison-table, chart-and-stat,
 * video, audio, team, pull-quote) render REAL widgets; the missing
 * testimonial component exists with structural provenance and never
 * fabricates; the donation defaults are neutral and the duplication
 * with commerce.donation-card is resolved by positioning; the retired
 * contact-form placeholder keeps published snapshots rendering while
 * leaving the palette and delegating to the real form; newsletter-cta
 * gains a real inline capture mode on the audience subscribe endpoint;
 * variantStyles presets resolve through the PX-02 cascade for the
 * shipped components; and kit blocks survive the §9.1 lifecycle
 * (validate / edit / duplicate / publish / render / round-trip /
 * rollback). See docs/v1/site/evidence/SITE-02-PX-04/RESULT.md.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { PresentationDocument } from '@/modules/presentation/contracts'
import { renderPresentation } from '@/modules/presentation/document'
import { hydratePublicComposition } from '@/modules/presentation/public-queries'
import { paletteFor } from '@/modules/presentation/puck-adapter'
import { resolveTheme } from '@/modules/presentation/registry'
import { resolveBlockStyle } from '@/modules/presentation/style-engine'
import { starterComponents } from '@/modules/presentation/themes/components'
import {
  applyLayoutAction,
  componentRegistry,
  migrateLayout,
  publishLayout,
  renderLayout,
  validateLayout,
  type LayoutBlock,
  type PageLayout,
} from '@/modules/public/page-builder'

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
  id: 'px04-layout',
  siteId: 'site-a',
  path: '/px04',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})

const ref = (id: string, label: string) => ({ id, siteId: 'site-a', label })

const NEW_COMPONENTS = [
  'publisher.testimonials',
  'publisher.pricing-table',
  'publisher.business-hours',
  'publisher.service-list',
  'publisher.contact-info',
  'publisher.button-group',
  'publisher.divider',
  'publisher.spacer',
  'publisher.callout',
  'publisher.badge',
  'publisher.icon',
  'publisher.certifications',
  'publisher.steps',
]

describe('PX-04 — registration, categories, and module declarations', () => {
  it('registers every new kit-A component in both shipped themes', () => {
    for (const themeId of ['neutral-starter', 'renegade-party']) {
      const theme = resolveTheme(themeId)
      for (const id of NEW_COMPONENTS) {
        expect(theme.componentRegistry[id], `${themeId}:${id}`).toBeDefined()
        expect(theme.componentRegistry[id].version).toBe(1)
      }
    }
  })

  it('declares module requirements only where the substrate is module-owned', () => {
    expect(componentRegistry['publisher.video'].requiresModules).toEqual(['media-studio'])
    expect(componentRegistry['publisher.audio'].requiresModules).toEqual(['media-studio'])
    expect(componentRegistry['publisher.newsletter-cta'].requiresModules).toEqual(['newsletter'])
    expect(componentRegistry['publisher.contact-form-placeholder'].requiresModules).toEqual([
      'forms',
    ])
    // The publisher donation CTA renders in full with no module.
    expect(componentRegistry['publisher.donation'].requiresModules).toBeUndefined()
    expect(componentRegistry['publisher.testimonials'].requiresModules).toBeUndefined()
  })

  it('keeps the retired placeholder out of the palette while the real form stays', () => {
    const document: PresentationDocument = {
      version: 1,
      siteId: 'site-a',
      theme: { id: 'neutral-starter', version: '1.0.0' },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout',
      slots: { main: [] },
    }
    const ids = paletteFor(document).flatMap((category) => category.components)
    expect(ids).not.toContain('publisher.contact-form-placeholder')
    expect(ids).toContain('publisher.form')
    for (const id of NEW_COMPONENTS) expect(ids).toContain(id)
  })
})

describe('PX-04 — variantStyles adoption resolves through the PX-02 cascade', () => {
  it('resolves hero and cta presets above defaults and below instance props', () => {
    const bare = (component: string, props: Record<string, unknown>): LayoutBlock =>
      ({ id: 'bare-1', component, componentVersion: 1, props }) as LayoutBlock
    const hero = componentRegistry['publisher.hero']
    expect(resolveBlockStyle(hero, bare('publisher.hero', { variant: 'split' })).base.width).toBe(
      'wide',
    )
    expect(
      resolveBlockStyle(hero, bare('publisher.hero', { variant: 'contained' })).base.background,
    ).toBe('surface')
    const cta = componentRegistry['publisher.cta']
    const resolved = resolveBlockStyle(cta, bare('publisher.cta', { variant: 'contained' }))
    expect(resolved.base.background).toBe('brand')
    expect(resolved.base.alignment).toBe('center')
    // An explicit instance prop still wins over the variant layer.
    const overridden = resolveBlockStyle(
      cta,
      bare('publisher.cta', { variant: 'contained', background: 'muted' }),
    )
    expect(overridden.base.background).toBe('muted')
    expect(overridden.base.alignment).toBe('center')
  })

  it('declares presets on the kit components this packet ships', () => {
    for (const id of [
      'publisher.newsletter-cta',
      'publisher.donation',
      'publisher.testimonials',
      'publisher.pricing-table',
      'publisher.team',
      'publisher.callout',
    ])
      expect(componentRegistry[id].variantStyles, id).toBeDefined()
  })
})

describe('PX-04 — the generic shells are real widgets now', () => {
  it('faq renders a native accordion, open-first when asked', () => {
    const html = render('publisher.faq', {
      question1: 'What does it cost?',
      answer1: 'Nothing to start.',
      question2: 'Can I leave?',
      answer2: 'Any time.',
      openFirst: true,
    })
    expect(html).toContain('<details open="">')
    expect(html).toContain('<summary>What does it cost?</summary>')
    expect(html).toContain('<summary>Can I leave?</summary>')
    expect(html).toContain('Nothing to start.')
  })

  it('faq with no questions keeps the shipped generic rendering', () => {
    const html = render('publisher.faq', { body: 'Legacy body text.' })
    expect(html).not.toContain('<details')
    expect(html).toContain('Legacy body text.')
  })

  it('comparison-table renders a semantic table in a labelled scroll region', () => {
    const html = render('publisher.comparison-table', {
      rowHeader: 'Plan',
      column1Header: 'Basic',
      column2Header: 'Pro',
      row1Label: 'Storage',
      row1Value1: '1 GB',
      row1Value2: '10 GB',
      row2Label: 'Support',
      row2Value1: 'Community',
      row2Value2: 'Priority',
    })
    expect(html).toContain('class="rg-table-scroll"')
    expect(html).toContain('role="region"')
    expect(html).toContain('<th scope="col">Basic</th>')
    expect(html).toContain('<th scope="row">Storage</th>')
    expect(html).toContain('<td>10 GB</td>')
  })

  it('chart-and-stat renders figures in stats mode and labelled bars in bars mode', () => {
    const stats = render('publisher.chart-and-stat', {
      stat1Value: '12k',
      stat1Label: 'Readers',
      stat2Value: '98%',
      stat2Label: 'Uptime',
    })
    expect(stats).toContain('rg-stat-value">12k<')
    expect(stats).toContain('Readers')
    const bars = render('publisher.chart-and-stat', {
      display: 'bars',
      bar1Label: 'Reach',
      bar1Value: 75,
      bar2Label: 'Retention',
      bar2Value: 40,
    })
    expect(bars).toContain('style="width:75%"')
    expect(bars).toContain('>75%<')
    expect(bars).toContain('Retention')
  })

  it('team renders member cards and pull-quote renders an attributed blockquote', () => {
    const team = render('publisher.team', {
      member1Name: 'Ada Editor',
      member1Role: 'Editor in chief',
      member1Bio: 'Runs the newsroom.',
      member2Name: 'Sam Press',
      member2Role: 'Printer',
    })
    expect(team).toContain('Ada Editor')
    expect(team).toContain('Editor in chief')
    expect(team).toContain('Sam Press')
    const quote = render('publisher.pull-quote', {
      body: 'Own your platform.',
      attribution: 'A founder',
    })
    expect(quote).toContain('<blockquote>')
    expect(quote).toContain('Own your platform.')
    expect(quote).toContain('— A founder')
  })

  it('feature-grid renders icon cards when features are filled and the factory output when not', () => {
    const filled = render('publisher.feature-grid', {
      feature1Title: 'Fast',
      feature1Text: 'Loads quickly.',
      feature1Icon: 'spark',
      feature2Title: 'Yours',
      feature2Text: 'Your data stays yours.',
      feature2Icon: 'shield',
    })
    expect(filled).toContain('rg-feature-grid')
    expect(filled).toContain('<svg')
    expect(filled).toContain('Loads quickly.')
    const legacy = render('publisher.feature-grid', { body: 'Legacy body text.' })
    expect(legacy).not.toContain('rg-feature-grid')
    expect(legacy).toContain('Legacy body text.')
    expect(legacy).toContain('data-block="Feature grid"')
  })
})

describe('PX-04 — testimonials: provenance is structural, nothing is fabricated', () => {
  it('renders quotes only with an author, plus context and an explicit rating', () => {
    const html = render('publisher.testimonials', {
      quote1: 'It just works.',
      author1: 'Jo Baker',
      context1: 'Bakery owner, San Antonio',
      rating1: '5',
      quote2: 'Anonymous praise with no name attached.',
    })
    expect(html).toContain('It just works.')
    expect(html).toContain('Jo Baker')
    expect(html).toContain('Bakery owner, San Antonio')
    expect(html).toContain('aria-label="Rated 5 out of 5 stars"')
    expect(html).not.toContain('Anonymous praise')
  })

  it('renders the configuration state — never invented reviews — when empty', () => {
    const html = render('publisher.testimonials', {})
    expect(html).toContain('data-testimonials-configuration')
    expect(html).toContain('No testimonials yet')
    expect(html).not.toContain('<blockquote>')
  })
})

describe('PX-04 — business and foundation kit renders', () => {
  it('pricing-table renders tiers with feature lists and CTAs', () => {
    const html = render('publisher.pricing-table', {
      tier1Name: 'Starter',
      tier1Price: '$0',
      tier1Period: 'per month',
      tier1Features: 'One site\nCommunity support',
      tier2Name: 'Studio',
      tier2Price: '$20',
      tier2Features: 'Everything in Starter',
      tier2Featured: true,
      tier2Cta: ref('cta-1', 'Start studio'),
    })
    expect(html).toContain('Starter')
    expect(html).toContain('$20')
    expect(html).toContain('Community support')
    expect(html).toContain('data-featured="true"')
  })

  it('business-hours renders only the days that are filled, with no open-now claim', () => {
    const html = render('publisher.business-hours', {
      mondayHours: '9 AM – 5 PM',
      saturdayHours: '10 AM – 2 PM',
    })
    expect(html).toContain('<dt>Monday</dt>')
    expect(html).toContain('9 AM – 5 PM')
    expect(html).not.toContain('Sunday')
    expect(html.toLowerCase()).not.toContain('open now')
  })

  it('service-list, contact-info, certifications, and steps render their entries', () => {
    const services = render('publisher.service-list', {
      service1Name: 'Setup',
      service1Description: 'We set it up.',
      service1Price: '$100',
    })
    expect(services).toContain('Setup')
    expect(services).toContain('$100')
    const contact = render('publisher.contact-info', {
      phone: '(210) 555-0100',
      email: 'hello@example.org',
      address: '1 Main St',
    })
    expect(contact).toContain('href="tel:2105550100"')
    expect(contact).toContain('href="mailto:hello@example.org"')
    expect(contact).toContain('1 Main St')
    const certs = render('publisher.certifications', {
      cert1Label: 'Licensed & insured',
      cert1Detail: 'State of Texas',
    })
    expect(certs).toContain('Licensed &amp; insured')
    expect(certs).toContain('State of Texas')
    const steps = render('publisher.steps', {
      step1Title: 'Sign up',
      step1Text: 'Create the account.',
      step2Title: 'Publish',
    })
    expect(steps).toContain('<ol class="rg-steps">')
    expect(steps).toContain('Sign up')
    expect(steps).toContain('Publish')
  })

  it('button-group, callout, badge, icon, divider, and spacer render', () => {
    const buttons = render('publisher.button-group', {
      button1: { ...ref('b1', 'Start'), href: '/start' },
      button1Style: 'primary',
      button2: { ...ref('b2', 'Docs'), href: '/docs' },
      button2Style: 'quiet',
    })
    expect(buttons).toContain('href="/start"')
    expect(buttons).toContain('btn btn-primary')
    expect(buttons).toContain('role="group"')
    const callout = render('publisher.callout', { tone: 'warning', body: 'Check the date.' })
    expect(callout).toContain('data-tone="warning"')
    expect(callout).toContain('role="note"')
    expect(render('publisher.badge', { badgeText: 'New', tone: 'brand' })).toContain(
      'rg-badge" data-tone="brand">New<',
    )
    const icon = render('publisher.icon', { icon: 'shield', iconLabel: 'Protected' })
    expect(icon).toContain('role="img"')
    expect(icon).toContain('<title>Protected</title>')
    const decorative = render('publisher.icon', { icon: 'star' })
    expect(decorative).toContain('aria-hidden="true"')
    expect(render('publisher.divider', { dividerStyle: 'dots' })).toContain('data-style="dots"')
    expect(render('publisher.spacer', { size: 'large' })).toContain('data-size="large"')
  })

  it('empty business blocks state their configuration honestly', () => {
    expect(render('publisher.pricing-table', {})).toContain('data-pricing-configuration')
    expect(render('publisher.business-hours', {})).toContain('data-hours-configuration')
    expect(render('publisher.contact-info', {})).toContain('data-contact-configuration')
    expect(render('publisher.certifications', {})).toContain('data-certifications-configuration')
  })
})

describe('PX-04 — PX-00 findings resolved', () => {
  it('donation defaults are neutral: no party, campaign, or compliance branding', () => {
    const html = renderToStaticMarkup(starterComponents['publisher.donation'].render({}))
    expect(html).toContain('Support this work')
    expect(html).toContain('Make a one-time contribution.')
    expect(html).not.toContain('FEC')
    expect(html).not.toContain('Grassroots')
    expect(html).not.toContain('Support Our Movement')
    expect(html).not.toContain('bg-red-600')
    // The shipped safe-unconfigured contract is untouched.
    expect(html).toContain('data-provider-state="safe-unconfigured"')
    expect(html).toContain('/donate?amount=25')
  })

  it('newsletter-cta keeps its link rendering by default and captures inline on request', () => {
    const linked = render('publisher.newsletter-cta', { title: 'The Dispatch', body: 'Weekly.' })
    expect(linked).toContain('href="/subscribe"')
    expect(linked).not.toContain('rg-newsletter-capture')
    const inline = render('publisher.newsletter-cta', {
      title: 'The Dispatch',
      body: 'Weekly.',
      mode: 'inline',
    })
    expect(inline).toContain('class="rg-newsletter-capture"')
    expect(inline).toContain('name="email"')
    expect(inline).toContain('type="email"')
    expect(inline).toContain('Email address')
  })

  it('the placeholder renders its legacy output without a form and the real form with one', () => {
    const legacy = render('publisher.contact-form-placeholder', { body: 'Legacy body text.' })
    expect(legacy).toContain('data-block="Contact form placeholder"')
    expect(legacy).toContain('Legacy body text.')
    const withForm = renderToStaticMarkup(
      starterComponents['publisher.contact-form-placeholder'].render({
        title: 'Write to us',
        form: ref('form-1', 'Contact'),
        formDefinition: {
          id: 'form-1',
          title: 'Contact us',
          endpoint: '/api/forms/form-1',
          fields: [{ key: 'email', type: 'email', label: 'Email address', required: true }],
        },
      }),
    )
    expect(withForm).toContain('data-form-id="form-1"')
    expect(withForm).toContain('name="email"')
  })
})

/* Hydration fixtures (the s2-06 fake-store idiom): resolvers project
 * canonical media records into bounded props; foreign and unavailable
 * records resolve to reasons, never invented content. */
type Doc = Record<string, any>

function matches(doc: Doc, where: any): boolean {
  if (!where) return true
  if (Array.isArray(where.and)) return where.and.every((w: any) => matches(doc, w))
  return Object.entries(where).every(([field, condition]) => {
    const c = condition as any
    if (c.equals !== undefined) return String(doc[field] ?? '') === String(c.equals)
    return true
  })
}

function makeStore() {
  const data: Record<string, Doc[]> = {
    videos: [
      {
        id: 'video-embed',
        site: 'site-a',
        title: 'Launch video',
        provider: 'youtube',
        externalId: 'abc123XYZ',
        embedUrl: 'https://www.youtube-nocookie.com/embed/abc123XYZ',
        availability: 'available',
        visibility: 'public',
        status: 'published',
      },
      {
        id: 'video-native',
        site: 'site-a',
        title: 'Studio tour',
        availability: 'available',
        visibility: 'public',
        status: 'published',
        nativeMedia: true,
        videoAsset: {
          id: 'asset-1',
          processingState: 'ready',
          outputs: [
            { filename: 'baseline.mp4' },
            { filename: 'stream.m3u8' },
            { filename: 'poster.jpg' },
          ],
        },
        captions: [
          { id: 'cap-1', language: 'en', label: 'English', kind: 'captions', default: true },
        ],
      },
      {
        id: 'video-gone',
        site: 'site-a',
        title: 'Gone',
        provider: 'youtube',
        externalId: 'abc123XYZ',
        embedUrl: 'https://www.youtube-nocookie.com/embed/abc123XYZ',
        availability: 'removed',
        visibility: 'public',
        status: 'published',
      },
    ],
    'podcast-episodes': [
      {
        id: 'ep-open',
        site: 'site-a',
        title: 'Open episode',
        status: 'published',
        visibility: 'public',
        audio: { id: 'audio-1', mimeType: 'audio/mpeg' },
        chapters: [
          { title: 'Intro', startTime: 0 },
          { title: 'Main segment', startTime: 95 },
        ],
        show: { feedVisibility: 'public' },
      },
      {
        id: 'ep-locked',
        site: 'site-a',
        title: 'Members episode',
        status: 'published',
        visibility: 'public',
        membersOnly: true,
        audio: { id: 'audio-secret', mimeType: 'audio/mpeg' },
        show: { feedVisibility: 'public' },
      },
    ],
    'form-definitions': [
      {
        id: 'form-1',
        site: 'site-a',
        visibility: 'public',
        name: 'contact',
        title: 'Contact us',
        activeSchema: 'schema-1',
        actions: [],
      },
    ],
    'form-schemas': [
      {
        id: 'schema-1',
        form: 'form-1',
        state: 'published',
        version: 1,
        locale: 'en',
        consentText: 'We reply by email.',
        consentRevision: 'r1',
        schema: { fields: [{ key: 'email', type: 'email', label: 'Email', required: true }] },
      },
    ],
  }
  const payload: any = {
    collections: { 'form-definitions': {}, 'form-schemas': {} },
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
  return payload
}

const documentWith = (blocks: LayoutBlock[]): PresentationDocument => ({
  version: 1,
  siteId: 'site-a',
  theme: { id: 'neutral-starter', version: '1.0.0' },
  template: { id: 'layout', version: '1.0.0' },
  surface: 'layout',
  slots: { main: blocks },
})

describe('PX-04 — video and audio blocks resolve real players', () => {
  it('projects an approved embed and a native video with its own playback URLs', async () => {
    const payload = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      documentWith([
        block('publisher.video', { link: ref('video-embed', 'Launch video') }, 'v-embed'),
        block('publisher.video', { link: ref('video-native', 'Studio tour') }, 'v-native'),
      ]),
    )
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/abc123XYZ"')
    expect(html).toContain('/video-media/asset-1/baseline.mp4')
    expect(html).toContain('/video-media/asset-1/stream.m3u8')
    expect(html).toContain('/video-captions/cap-1')
  })

  it('resolves removed and foreign videos to honest reasons', async () => {
    const payload = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      documentWith([
        block('publisher.video', { link: ref('video-gone', 'Gone') }, 'v-gone'),
        block('publisher.video', { link: ref('video-foreign', 'Foreign') }, 'v-foreign'),
      ]),
    )
    const [gone, foreign] = hydrated.slots.main ?? []
    expect(gone.props.videoUnavailable).toBe('This video has been removed.')
    expect(foreign.props.videoUnavailable).toBe('The selected video is not available on this site.')
  })

  it('projects an open episode with chapters and a locked episode with NO audio URL', async () => {
    const payload = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      documentWith([
        block('publisher.audio', { link: ref('ep-open', 'Open episode') }, 'a-open'),
        block('publisher.audio', { link: ref('ep-locked', 'Members episode') }, 'a-locked'),
      ]),
    )
    const [open, locked] = hydrated.slots.main ?? []
    expect(open.props.audioProjection).toMatchObject({ locked: false, src: '/media/audio-1' })
    expect(locked.props.audioProjection).toEqual({ title: 'Members episode', locked: true })
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('/media/audio-1')
    expect(html).not.toContain('audio-secret')
    expect(html).toContain('for members')
  })

  it('resolves the placeholder’s selected form like a real form block', async () => {
    const payload = makeStore()
    const hydrated = await hydratePublicComposition(
      payload,
      documentWith([
        block('publisher.contact-form-placeholder', { form: ref('form-1', 'Contact') }, 'p-1'),
      ]),
    )
    const [placeholder] = hydrated.slots.main ?? []
    expect(placeholder.props.formDefinition).toMatchObject({ id: 'form-1' })
    const html = renderToStaticMarkup(renderPresentation(hydrated, resolveTheme('neutral-starter')))
    expect(html).toContain('data-form-id="form-1"')
  })
})

describe('PX-04 — §9.1 lifecycle for kit blocks', () => {
  const kitLayout = () =>
    layout([
      block(
        'publisher.faq',
        { question1: 'Why?', answer1: 'Because it is yours.', openFirst: true },
        'faq-1',
      ),
      block(
        'publisher.testimonials',
        { quote1: 'It just works.', author1: 'Jo Baker', rating1: '5' },
        'tst-1',
      ),
      block('publisher.pricing-table', { tier1Name: 'Starter', tier1Price: '$0' }, 'prc-1'),
    ])

  it('validates, publishes, and renders kit blocks through the public path', () => {
    const draft = kitLayout()
    expect(validateLayout(draft).errors).toEqual([])
    const published = publishLayout(draft, ['layout:publish'])
    expect(published.status).toBe('published')
    const html = renderToStaticMarkup(renderLayout(published, 'all'))
    expect(html).toContain('<summary>Why?</summary>')
    expect(html).toContain('Jo Baker')
    expect(html).toContain('Starter')
  })

  it('edits, duplicates without aliasing, round-trips, and rolls back a delete', () => {
    const original = kitLayout()
    const edited = applyLayoutAction(original, {
      type: 'edit',
      id: 'faq-1',
      props: { question1: 'Why own it?' },
    })
    expect(edited.blocks[0].props.question1).toBe('Why own it?')
    const duplicated = applyLayoutAction(edited, { type: 'duplicate', id: 'tst-1', newId: 'tst-2' })
    expect(duplicated.blocks.map((b) => b.id)).toEqual(['faq-1', 'tst-1', 'tst-2', 'prc-1'])
    expect(validateLayout(duplicated).errors).toEqual([])
    ;(duplicated.blocks[2].props as Record<string, unknown>).author1 = 'MUTATED'
    expect(duplicated.blocks[1].props.author1).toBe('Jo Baker')
    const revived = JSON.parse(JSON.stringify(duplicated)) as PageLayout
    expect(validateLayout(revived).errors).toEqual([])
    expect(migrateLayout(revived).blocks).toEqual(duplicated.blocks)
    const deleted = applyLayoutAction(duplicated, { type: 'delete', id: 'prc-1' })
    expect(deleted.blocks).toHaveLength(3)
    const restored = applyLayoutAction(deleted, {
      type: 'undo-delete',
      block: duplicated.blocks[3],
      at: 3,
    })
    expect(restored.blocks.map((b) => b.id)).toEqual(['faq-1', 'tst-1', 'tst-2', 'prc-1'])
  })

  it('rejects invalid kit props at the same gates as every other block', () => {
    const bad = layout([
      block('publisher.chart-and-stat', { display: 'bars', bar1Label: 'X', bar1Value: 140 }, 'c-1'),
      block('publisher.testimonials', { rating1: '6' }, 't-1'),
    ])
    const errors = validateLayout(bad).errors.join('\n')
    expect(errors).toContain('bar1Value is too large')
    expect(errors).toContain('rating1 is not theme-approved')
  })
})

describe('PX-04 — starter.css kit rules are pinned', () => {
  it('ships the accordion, table-scroll, bars, and collapse rules', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    expect(css).toContain('.rg-faq summary')
    expect(css).toContain('.rg-table-scroll')
    expect(css).toContain('overflow-x: auto')
    expect(css).toContain('.rg-bar-fill')
    expect(css).toContain('minmax(0, 1fr)')
    const kit = css.slice(css.indexOf('Widget kit A (SITE-02 PX-04)'))
    expect(kit).toContain('.rg-testimonials')
    expect(kit).toContain('.rg-pricing')
    expect(kit).toContain('@media (max-width: 640px)')
  })
})
