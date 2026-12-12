import type { StarterDefinition, StarterFormDef } from '../contracts'
import {
  blk,
  formBlk,
  kitGlobals,
  legalPages,
  lnk,
  mediaDef,
  notFoundLayout,
  shell,
} from './shared'

/**
 * Events venue flagship kit — The Linden Hall.
 *
 * Journey (draft §6.11): calendar -> event detail -> registration /
 * booking inquiry. Public events list through the events module's
 * bounded query; the booking inquiry is a real installed form, and
 * the site never calls a date held until the contract step.
 */

const bookingForm: StarterFormDef = {
  ref: 'booking-inquiry',
  name: 'Booking Inquiry',
  title: 'Ask about your date',
  template: 'event-rsvp',
  publicPath: '/forms/booking-inquiry',
  consentText:
    'The Linden Hall uses these details only to answer your booking inquiry. We do not sell or share them.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    { key: 'date', type: 'date', required: true, label: 'Date you are considering' },
    {
      key: 'guests',
      type: 'number',
      required: true,
      label: 'Expected guests',
      helpText: 'The hall seats 180 for dinner, 240 standing in the garden season.',
    },
    {
      key: 'occasion',
      type: 'textarea',
      required: true,
      label: 'Tell us about the occasion',
      helpText:
        'Wedding, fundraiser, reunion, performance — and anything the hall should know early.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New booking inquiry — check the calendar and reply' },
  ],
}

export const eventsVenueStarter: StarterDefinition = {
  id: 'events-venue',
  name: 'The Linden Hall',
  archetype: 'events',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'An events venue site: public calendar, rental details with honest capacities, and a booking inquiry form answered by a person.',
  description:
    'Events flagship kit. A visitor checks what is on, reads the rental terms with capacities stated plainly, and asks about a date through a real installed form. Arch-and-garden art direction in bronze and ink; the calendar runs on the events module.',
  features: [
    'Public events calendar via the events module query',
    'Booking inquiry form installed with the starter (contact + task intake)',
    'Capacities, pricing posture, and rental terms published as pages',
    'Venue stories and seasonal notes as articles',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['events', 'forms'],
    optionalModules: ['media-studio'],
    requiredCollections: [
      'sites',
      'members',
      'profiles',
      'publications',
      'media-assets',
      'content',
      'page-layouts',
      'form-definitions',
      'form-schemas',
      'events',
    ],
    optionalProviders: [],
  },
  navigation: {
    primary: [
      { label: 'What\u2019s On', href: '/events' },
      { label: 'Rent the Hall', href: '/rent' },
      { label: 'The Space', href: '/space' },
      { label: 'Notes', href: '/articles' },
      { label: 'Book', href: '/book' },
    ],
    footer: [
      { label: 'What\u2019s On', href: '/events' },
      { label: 'Rental Terms', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'The Linden Hall',
    siteDescription: 'A hall and garden for weddings, gatherings, and loud good evenings.',
    footerText: 'The Linden Hall. Dates are held by contract, never by hopeful email.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f6f3ee',
      'color.surface': '#ffffff',
      'color.ink': '#262019',
      'color.accent': '#854d0e',
      'color.focus': '#854d0e',
      'color.muted': '#6d6357',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'Georgia, serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '1rem',
      'widths.content': '72rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '200ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-lindenhall-hero',
      title: 'Linden Hall arch and lights',
      filename: 'lindenhall-hero.svg',
      altText: 'A great arch strung with warm lights.',
      description: 'Original arch artwork for the Linden Hall homepage hero.',
    }),
    mediaDef({
      id: 'media-lindenhall-tables',
      title: 'Linden Hall set tables',
      filename: 'lindenhall-tables.svg',
      altText: 'Round tables set for an evening event.',
      description: 'Table artwork for the rental pages.',
    }),
    mediaDef({
      id: 'media-lindenhall-mark',
      title: 'Linden Hall arch mark',
      filename: 'lindenhall-mark.svg',
      kind: 'graphic',
      altText: 'A single arch in bronze over a ground line.',
      description: 'Linden Hall arch mark used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-lindenhall-garden',
      title: 'Linden Hall garden',
      filename: 'lindenhall-garden.svg',
      altText: 'Garden trees and a lantern tree at dusk.',
      description: 'Garden artwork for the space pages.',
    }),
  ],
  members: [
    {
      email: 'willa@lindenhall.example',
      displayName: 'Willa Grant',
      handle: 'willa-grant',
      bio: 'Events director. Has run four hundred evenings in this hall and keeps the checklist to prove it.',
      roleTitle: 'Events Director',
    },
    {
      email: 'amos@lindenhall.example',
      displayName: 'Amos Feld',
      handle: 'amos-feld',
      bio: 'House manager. Sound, light, load-in, and the calm voice on the radio.',
      roleTitle: 'House Manager',
    },
  ],
  pages: [
    {
      title: 'About The Linden Hall',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'A 1928 dance hall, restored slowly, rented honestly.',
      body: '## The hall\n\nThe Linden Hall was built in 1928 as a dance hall, spent the middle of the century as a warehouse, and was restored over six years by people who kept finding reasons not to hurry. The arch is original. The floor is original, refinished twice. The garden is new and already opinionated.\n\nWe host weddings, fundraisers, reunions, performances, and the occasional very serious chess tournament. The calendar mixes public events with private rentals, and the public ones are the soul of the place.\n\n### The Linden rule\n\nOne event a day. Your event is the only event; the staff you meet at the walkthrough are the staff on the night.',
      status: 'published',
    },
    {
      title: 'Rental Terms & Capacities',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary:
        'Capacities, what the rental includes, how dates are held, and the noise rules — in writing.',
      body: '## Rental terms\n\n### Capacities\n\nThe hall seats 180 for dinner and 220 for a performance; the garden holds 240 standing in season. These are the comfortable numbers, not the fire-code numbers — we publish the ones your guests will feel.\n\n### What the rental includes\n\nTables, chairs, the house sound and light rigs, a house manager on the night, and the garden. Catering is yours to choose from any licensed caterer; our list of regulars is a starting point, not a requirement.\n\n### Holding a date\n\nA date is held when the contract is signed and the deposit lands — never by inquiry, however enthusiastic. Inquiries are answered in order, and we will tell you plainly if your date is already held or being circled.\n\n### Noise & neighbors\n\nAmplified music moves indoors at ten; the garden goes quiet at ten-thirty. The hall has kept its neighbors for a century by keeping this rule, and your event inherits the goodwill.\n\nThis page is the starter copy the site shipped with; the hall replaces it with its executed terms before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'The Linden Hall',
      contactEmail: 'events@lindenhall.example',
      note: 'Booking inquiries are kept with the event file when a date is contracted, so the walkthrough notes and the night\u2019s checklist stay attached to the record.',
    }),
  ],
  articles: [
    {
      title: 'One Event a Day: The Rule That Runs This Hall',
      slug: 'one-event-a-day',
      canonicalPath: '/articles/one-event-a-day',
      summary: 'Why the Linden never double-books, and what it costs us — in writing, gladly.',
      body: 'Plenty of venues run two events a day: out by four, reset by six, next wedding by seven. The math works and the evenings feel it — staff running on turnover adrenaline, the first event\u2019s flowers in the second event\u2019s photographs.\n\nThe Linden rule is one event a day. Your walkthrough staff are your night staff. The hall is set the day before, not the hour before. It costs us the second booking, every time, and it is the reason our referral book is thick.\n\nA venue sells one thing, underneath the chairs and the lighting: the feeling that the evening was the only thing in the world. That feeling does not survive a turnover.',
      tags: ['the-hall', 'rentals'],
      publishedAt: new Date(Date.now() - 86400000 * 6).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'The Load-In Checklist, Published',
      slug: 'load-in-checklist',
      canonicalPath: '/articles/load-in-checklist',
      summary: 'Forty-one items, learned over four hundred evenings, free to steal.',
      body: 'Every venue has a load-in checklist. Ours took four hundred evenings to write, and we publish it because the best-run events we host are the ones whose planners knew it in advance.\n\nThe famous items: tape the cable runs before the chairs go down, not after. The band\u2019s dinner is at soundcheck, not at service. Somebody owns the rings, the license, and the card box — by name, in writing, before the day.\n\nThe full list goes to every booking at contract. The short version is the hall\u2019s philosophy in miniature: nothing on the night should be decided for the first time on the night.',
      tags: ['rentals', 'planning'],
      publishedAt: new Date(Date.now() - 86400000 * 19).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Garden Season Notes: What Blooms When',
      slug: 'garden-season-notes',
      canonicalPath: '/articles/garden-season-notes',
      summary: 'Planning a garden event? The honest bloom calendar, including the mud weeks.',
      body: 'The garden is the hall\u2019s second room, and like all outdoor rooms it keeps its own calendar. Couples ask us when it looks best; here is the honest answer, month by month.\n\nLate spring is the show-off season — the lindens leaf out and the whole garden smells like the name. High summer is lush and hot; evening events are glorious, afternoon ceremonies are a negotiation with the sun. Early autumn is the photographer\u2019s favorite and the regulars\u2019 secret.\n\nAnd the mud weeks are real: two stretches, named in the rental walkthrough, when the lawn is honest about being a lawn. We publish this because a venue that hides its mud will hide other things.',
      tags: ['the-hall', 'garden'],
      publishedAt: new Date(Date.now() - 86400000 * 33).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Linden Event Page Template',
      path: '__template__/event-page',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-event-hero',
          'publisher.hero',
          shell({
            title: 'Event title',
            body: 'What it is, when the doors open, and who it is for.',
            media: lnk('/starter-assets/lindenhall-hero.svg', 'The arch, strung with lights'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-event-body',
          'publisher.rich-content',
          shell({
            title: 'About this event',
            body: 'The program, the performers, ticket posture, and the rain plan where relevant.',
          }),
        ),
      ],
    },
    {
      name: 'Linden Rental Page Template',
      path: '__template__/rental-page',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-rental-hero',
          'publisher.hero',
          shell({
            title: 'Rental configuration',
            body: 'Capacity as your guests will feel it, and what the setup includes.',
            media: lnk('/starter-assets/lindenhall-tables.svg', 'Set tables'),
          }),
        ),
        blk(
          'tpl-rental-cta',
          'publisher.cta',
          shell({
            title: 'Ask about your date',
            body: 'Inquiries are answered in order, by a person, with the calendar open.',
            link: lnk('/book', 'Ask about a date'),
            variant: 'contained',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Upcoming Events Query',
      path: '__pattern__/upcoming-events',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-events',
          'publisher.query-list',
          shell({
            title: 'Coming up at the Linden',
            body: 'Public events from the hall calendar.',
            query: { collection: 'events', limit: 4, sort: 'newest' },
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Capacity Facts',
      path: '__pattern__/capacity-facts',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-capacity',
          'publisher.chart-and-stat',
          shell({
            title: 'The hall, by numbers',
            body: 'Comfortable capacities — the ones your guests will feel, not the fire-code maximums.',
            stat1Value: '180',
            stat1Label: 'Seated for dinner',
            stat2Value: '220',
            stat2Label: 'Performance seating',
            stat3Value: '240',
            stat3Label: 'Garden, standing, in season',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Date Inquiry Band',
      path: '__pattern__/date-inquiry-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-inquiry-note',
          'publisher.callout',
          shell({
            title: 'How dates work',
            body: 'An inquiry starts the conversation; a signed contract and deposit hold the date. We answer inquiries in order and tell you plainly where your date stands.',
            tone: 'info',
            width: 'standard',
          }),
        ),
        formBlk('pat-inquiry-form', bookingForm, { width: 'standard' }),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'lindenhall',
    brand: 'The Linden Hall',
    tagline: 'A hall and garden.',
    announcement: {
      message: 'Garden season booking is open — one event a day, as always.',
      ctaLabel: 'Ask about your date',
      href: '/book',
    },
    nav: [
      { label: 'What\u2019s On', href: '/events' },
      { label: 'Rent the Hall', href: '/rent' },
      { label: 'The Space', href: '/space' },
      { label: 'Notes', href: '/articles' },
    ],
    cta: {
      title: 'Your date, our whole day',
      body: 'One event a day means your evening is the only one in the building.',
      href: '/book',
      label: 'Ask about your date',
    },
    footerColumns: [
      {
        title: 'Visit',
        items: [
          { label: 'What\u2019s on', href: '/events' },
          { label: 'The space', href: '/space' },
          { label: 'Notes', href: '/articles' },
        ],
      },
      {
        title: 'Rent',
        items: [
          { label: 'Rent the hall', href: '/rent' },
          { label: 'Rental terms', href: '/disclosure' },
          { label: 'Ask about a date', href: '/book' },
        ],
      },
    ],
    legalText: '© The Linden Hall. One event a day since the restoration.',
  }),
  layouts: [
    {
      name: 'Linden Hall Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'One event a day, under the arch.',
            body: 'The Linden Hall is a 1928 dance hall and garden hosting weddings, fundraisers, performances, and gatherings of every seriousness. One event a day: your evening is the only one in the building.',
            link: lnk('/events', 'See what\u2019s on'),
            media: lnk('/starter-assets/lindenhall-hero.svg', 'The arch, strung with lights'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-events',
          'publisher.query-list',
          shell({
            title: 'Coming up at the Linden',
            body: 'Public events from the hall calendar.',
            query: { collection: 'events', limit: 4, sort: 'newest' },
            background: 'surface',
          }),
        ),
        blk(
          'home-space',
          'publisher.hero-media',
          shell({
            title: 'The space',
            body: 'The original arch, a refinished dance floor, and a garden that smells like its name in late spring.',
            media: lnk('/starter-assets/lindenhall-garden.svg', 'The garden at dusk'),
            link: lnk('/space', 'Tour the space'),
            variant: 'split',
          }),
        ),
        blk(
          'home-capacity',
          'publisher.chart-and-stat',
          shell({
            title: 'The hall, by numbers',
            body: 'Comfortable capacities, honestly stated.',
            stat1Value: '180',
            stat1Label: 'Seated for dinner',
            stat2Value: '220',
            stat2Label: 'Performance seating',
            stat3Value: '240',
            stat3Label: 'Garden, standing, in season',
          }),
        ),
      ],
    },
    {
      name: 'Linden Events',
      path: '/events',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'events-hero',
          'publisher.hero',
          shell({
            title: 'What\u2019s on',
            body: 'Public events at the Linden: concerts, dances, markets, and the occasional very serious chess tournament.',
            media: lnk('/starter-assets/lindenhall-hero.svg', 'The arch, strung with lights'),
          }),
        ),
        blk(
          'events-list',
          'publisher.query-list',
          shell({
            title: 'The calendar',
            body: 'Every public event, newest listed first.',
            query: { collection: 'events', limit: 10, sort: 'newest' },
          }),
        ),
        blk(
          'events-private-note',
          'publisher.callout',
          shell({
            title: 'Private dates',
            body: 'Private rentals do not appear on the public calendar. A date absent here may still be held — the booking inquiry is the source of truth.',
            tone: 'info',
          }),
        ),
      ],
    },
    {
      name: 'Linden Rent',
      path: '/rent',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'rent-hero',
          'publisher.hero',
          shell({
            title: 'Rent the hall',
            body: 'The whole building, the garden, the house rigs, and a house manager on the night — for one event: yours.',
            media: lnk('/starter-assets/lindenhall-tables.svg', 'Set tables'),
            link: lnk('/book', 'Ask about your date'),
          }),
        ),
        blk(
          'rent-includes',
          'publisher.service-list',
          shell({
            title: 'What the rental includes',
            service1Name: 'The full day',
            service1Description:
              'Access from morning load-in to the last dance. One event a day means no turnover clock.',
            service1Price: 'In the rental',
            service2Name: 'Tables, chairs & rigs',
            service2Description:
              'House tables and chairs, sound and light rigs, set by our crew to your plan.',
            service2Price: 'In the rental',
            service3Name: 'House manager',
            service3Description: 'A named manager on the night, on radio, owning the checklist.',
            service3Price: 'In the rental',
            service4Name: 'Catering freedom',
            service4Description:
              'Any licensed caterer. Our regulars list is a starting point, never a requirement.',
            service4Price: 'Your choice',
          }),
        ),
        blk(
          'rent-terms-link',
          'publisher.cta',
          shell({
            title: 'The terms, in writing',
            body: 'Capacities, date-holding, and the noise rules are published before you ever inquire.',
            link: lnk('/disclosure', 'Read the rental terms'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Linden Space',
      path: '/space',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'space-hero',
          'publisher.hero',
          shell({
            title: 'The space',
            body: 'Built in 1928, warehoused mid-century, restored over six years by people who kept finding reasons not to hurry.',
            media: lnk('/starter-assets/lindenhall-garden.svg', 'The garden at dusk'),
          }),
        ),
        blk(
          'space-body',
          'publisher.rich-content',
          shell({
            title: 'Hall & garden',
            body: 'The arch is original; the floor is original and refinished twice; the garden is new and already opinionated. Dinner seats 180 in the hall; the garden takes 240 standing in season. The rental walkthrough covers both, plus the mud weeks, because a venue that hides its mud will hide other things.',
          }),
        ),
        blk(
          'space-garden-link',
          'publisher.cta',
          shell({
            title: 'Planning around the garden?',
            body: 'The honest bloom calendar — including the mud weeks — is in our notes.',
            link: lnk('/articles/garden-season-notes', 'Read the garden notes'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Linden Book',
      path: '/book',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'book-hero',
          'publisher.hero',
          shell({
            title: 'Ask about your date',
            body: 'Tell us the date, the crowd, and the occasion. Willa answers every inquiry personally, with the calendar open.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('book-form', bookingForm, { width: 'standard' }),
      ],
    },
    notFoundLayout({
      brand: 'The Linden Hall',
      voice:
        'That page is not on the calendar — it does not exist on this site. Head back to the homepage; what\u2019s on and how to book are both linked there.',
    }),
  ],
  forms: [bookingForm],
}
