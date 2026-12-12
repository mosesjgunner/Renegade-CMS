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
 * Restaurant & cafe flagship kit — Marigold Table.
 *
 * Journey (draft §6.2): menu and hours -> reservation inquiry ->
 * recorded request. The reservation form is a real installed form;
 * the site never claims a table is booked until a human confirms.
 */

const reservationForm: StarterFormDef = {
  ref: 'reservation',
  name: 'Reservation Request',
  title: 'Request a table',
  template: 'event-rsvp',
  publicPath: '/forms/reservation',
  consentText:
    'Marigold Table uses these details only to arrange your reservation. We do not sell or share them.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    { key: 'date', type: 'date', required: true, label: 'Date' },
    {
      key: 'party',
      type: 'number',
      required: true,
      label: 'Party size',
      helpText: 'For parties over eight, call us — we set the big table by hand.',
    },
    {
      key: 'notes',
      type: 'textarea',
      label: 'Anything we should know? (optional)',
      helpText: 'Occasions, allergies, high chairs, quiet corners.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New reservation request — confirm with the guest' },
  ],
}

export const restaurantCafeStarter: StarterDefinition = {
  id: 'restaurant-cafe',
  name: 'Marigold Table',
  archetype: 'restaurant',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A seasonal cafe site with a real menu, posted hours, private-event notes, and a reservation request form that a human confirms.',
  description:
    'Restaurant flagship kit. Guests read the menu and the hours, then request a table through a real installed form — the site says plainly that a person confirms every request. Warm editorial art direction in marigold and cream, with the kitchen\u2019s sourcing standards on the disclosure page.',
  features: [
    'Menu and hours presented as first-class pages',
    'Reservation request form installed with the starter (contact + task intake)',
    'Private events and catering page family',
    'Sourcing and allergen disclosure written the way a kitchen actually talks',
    'Seasonal journal articles from the kitchen',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['forms'],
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
    ],
    optionalProviders: [],
  },
  navigation: {
    primary: [
      { label: 'Menu', href: '/menu' },
      { label: 'Visit', href: '/visit' },
      { label: 'Private Events', href: '/private-events' },
      { label: 'Journal', href: '/articles' },
      { label: 'Reserve', href: '/reserve' },
    ],
    footer: [
      { label: 'Menu', href: '/menu' },
      { label: 'Request a Table', href: '/reserve' },
      { label: 'Sourcing & Allergens', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Marigold Table',
    siteDescription: 'A seasonal cafe — breakfast and lunch, cooked close to the garden.',
    footerText: 'Marigold Table. Menus change with the market; hours and kindness do not.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#faf5ec',
      'color.surface': '#fffdf8',
      'color.ink': '#2b2118',
      'color.accent': '#b45309',
      'color.focus': '#b45309',
      'color.muted': '#6f6152',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'Georgia, serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '1rem',
      'widths.content': '68rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '150ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-marigold-hero',
      title: 'Marigold plate illustration',
      filename: 'marigold-hero.svg',
      altText: 'A plated dish with rising steam, drawn in marigold and rust.',
      description: 'Original plate illustration for the Marigold Table homepage hero.',
    }),
    mediaDef({
      id: 'media-marigold-menu',
      title: 'Marigold menu lines',
      filename: 'marigold-menu.svg',
      altText: 'Menu items and prices suggested by soft lines on cream paper.',
      description: 'Menu-page artwork in the Marigold hand.',
    }),
    mediaDef({
      id: 'media-marigold-mark',
      title: 'Marigold sun mark',
      filename: 'marigold-mark.svg',
      kind: 'graphic',
      altText: 'A marigold sun with a dashed ring.',
      description: 'Marigold Table mark used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-marigold-table',
      title: 'Marigold set table',
      filename: 'marigold-table.svg',
      altText: 'A set cafe table with two plates and a small vase.',
      description: 'Table-setting artwork for the visit and events pages.',
    }),
  ],
  members: [
    {
      email: 'fern@marigold.example',
      displayName: 'Fern Okafor',
      handle: 'fern-okafor',
      bio: 'Chef and co-owner. Writes the menu on Sunday nights with the market list in hand.',
      roleTitle: 'Chef & Co-owner',
    },
    {
      email: 'tom@marigold.example',
      displayName: 'Tom Reyes',
      handle: 'tom-reyes',
      bio: 'Front of house. Knows the regulars\u2019 orders and most of their dogs\u2019 names.',
      roleTitle: 'Host & Co-owner',
    },
  ],
  pages: [
    {
      title: 'About Marigold Table',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'A small cafe with a short menu and a long memory for its regulars.',
      body: '## Why Marigold\n\nWe opened Marigold Table because we wanted the kind of cafe we kept looking for: a short menu that changes when the market does, coffee poured like we mean it, and a room where nobody is rushed out of a chair.\n\nThe menu is written every Sunday night from the week\u2019s market list. When something is gone, it is gone — we would rather 86 a dish than serve a tired version of it.\n\n### The room\n\nThirty-two seats, a counter for six, and a patio when the weather behaves. Laptops are welcome before eleven and after two; lunch belongs to lunch.',
      status: 'published',
    },
    {
      title: 'Sourcing & Allergen Disclosure',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'Where the food comes from, and what is in it — ask us anything.',
      body: '## Sourcing & allergen disclosure\n\n### Sourcing\n\nProduce comes from farms within the county whenever the season allows; the week\u2019s sources are chalked by the door. Eggs and dairy are local year-round. Coffee is roasted in-state and bought on a standing order so the roaster can plan.\n\n### Allergens\n\nOur kitchen handles wheat, eggs, dairy, nuts, and shellfish. We keep a current ingredient book at the counter for every dish on the menu — ask, and we will walk it with you. Tell us about an allergy on your reservation request and the kitchen will plan around it before you sit down.\n\nMenus describe dishes as served on the day; ingredients can change with the market, and the counter book is the source of truth.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Marigold Table',
      contactEmail: 'hello@marigold.example',
      note: 'Reservation requests are kept for the season so we can honor the notes you sent with them — the high chair, the quiet corner, the allergy the kitchen planned around.',
    }),
  ],
  articles: [
    {
      title: 'The Menu Is Written on Sundays',
      slug: 'menu-written-on-sundays',
      canonicalPath: '/articles/menu-written-on-sundays',
      summary:
        'How the week\u2019s market list becomes the week\u2019s menu, and why we will not print a permanent one.',
      body: 'People ask why we do not print a proper menu. The honest answer is that a printed menu is a promise the seasons will not let us keep.\n\nOn Sunday night the market list lands: what the farms actually picked, what the fish counter actually has, what looks tired and what looks like it was grown for us personally. The menu gets written from that list, in pencil first.\n\nSome dishes survive every week because the regulars would riot. The rest rotate, and the rotation is the point — a cafe that cooks what is in front of it tastes like the place it is in.',
      tags: ['kitchen-notes', 'seasons'],
      publishedAt: new Date(Date.now() - 86400000 * 3).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'A Short Defense of the Counter',
      slug: 'defense-of-the-counter',
      canonicalPath: '/articles/defense-of-the-counter',
      summary: 'Six stools, the whole kitchen in view, and the best seat in the house.',
      body: 'The counter is where we would sit. You see the pass, you hear the tickets, you get the taste of whatever is being tested for next week if you look even mildly interested.\n\nSolo diners get the counter pitch first because it is genuinely the best seat: the coffee refills find you faster, the kitchen talks to you, and nobody performs the pity glance reserved for a table for one.\n\nCome sit. First-timers get the tour of the menu whether they ask or not.',
      tags: ['the-room', 'kitchen-notes'],
      publishedAt: new Date(Date.now() - 86400000 * 11).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'What "Seasonal" Means on Our Chalkboard',
      slug: 'what-seasonal-means',
      canonicalPath: '/articles/what-seasonal-means',
      summary: 'Not a marketing word — a constraint we cook inside, spelled out.',
      body: '"Seasonal" gets printed on menus that serve strawberries in January. Here is what it means at Marigold, in writing, so you can hold us to it.\n\n- The chalkboard vegetables were picked within the county this week, or the dish does not run.\n- When a farm\u2019s season ends, its dish ends, even the popular ones. Especially the popular ones.\n- Preserving is part of the season: the pickles and preserves on winter plates were summer\u2019s surplus, put up in our kitchen.\n\nIt costs us some convenience and buys the only thing we are selling: food that tastes like where and when you are.',
      tags: ['sourcing', 'seasons'],
      publishedAt: new Date(Date.now() - 86400000 * 24).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Marigold Menu Section Template',
      path: '__template__/menu-section',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-menu-hero',
          'publisher.hero',
          shell({
            title: 'Menu section',
            body: 'What this part of the menu is, and when it is served.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        blk(
          'tpl-menu-list',
          'publisher.service-list',
          shell({
            title: 'On the board',
            body: 'Prices as served today; the chalkboard in the room is the source of truth.',
            service1Name: 'First dish',
            service1Description: 'What is in it, plainly.',
            service1Price: '$0',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Marigold Journal Template',
      path: '__template__/journal-entry',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-journal-media',
          'publisher.hero-media',
          shell({
            title: 'From the kitchen journal',
            body: 'Notes on the season, the room, and the work.',
            media: lnk('/starter-assets/marigold-table.svg', 'A set cafe table'),
            variant: 'split',
          }),
        ),
        blk(
          'tpl-journal-body',
          'publisher.rich-content',
          shell({
            title: 'The note',
            body: 'Short, specific, and signed by whoever wrote it.',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Menu Board',
      path: '__pattern__/menu-board',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-menu-list',
          'publisher.service-list',
          shell({
            title: 'From the board',
            body: 'Served until it runs out; the board in the room is the source of truth.',
            service1Name: 'Marigold eggs',
            service1Description: 'Soft-scrambled on grilled bread with herb oil and flaky salt.',
            service1Price: '$13',
            service2Name: 'Market grain bowl',
            service2Description:
              'The week\u2019s grains and roasted vegetables, green sauce, a jammy egg.',
            service2Price: '$15',
            service3Name: 'Soup of the day',
            service3Description: 'Written on the board; always with grilled bread.',
            service3Price: '$9',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Hours & Find Us',
      path: '__pattern__/hours-find-us',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-visit-hours',
          'publisher.business-hours',
          shell({
            title: 'Hours',
            tuesdayHours: '8:00 AM – 3:00 PM',
            wednesdayHours: '8:00 AM – 3:00 PM',
            thursdayHours: '8:00 AM – 3:00 PM',
            fridayHours: '8:00 AM – 3:00 PM',
            saturdayHours: '9:00 AM – 3:00 PM',
            sundayHours: '9:00 AM – 2:00 PM',
            width: 'standard',
          }),
        ),
        blk(
          'pat-visit-contact',
          'publisher.contact-info',
          shell({
            title: 'Find us',
            phone: '(555) 014-7730',
            email: 'hello@marigold.example',
            address: '14 Garden Row — corner of Garden & 5th',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Reservation Band',
      path: '__pattern__/reservation-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-reserve-note',
          'publisher.callout',
          shell({
            title: 'A note on reservations',
            body: 'Requests are requests until a person confirms them — usually within the hour during service. For parties over eight, call us.',
            tone: 'info',
            width: 'standard',
          }),
        ),
        formBlk('pat-reserve-form', reservationForm, { width: 'standard' }),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'marigold',
    brand: 'Marigold Table',
    tagline: 'Seasonal cafe.',
    announcement: {
      message: 'The winter menu is on the board — soup season is open.',
      ctaLabel: 'See the menu',
      href: '/menu',
    },
    nav: [
      { label: 'Menu', href: '/menu' },
      { label: 'Visit', href: '/visit' },
      { label: 'Private Events', href: '/private-events' },
      { label: 'Journal', href: '/articles' },
    ],
    cta: {
      title: 'Hungry?',
      body: 'Request a table and we will write back to confirm.',
      href: '/reserve',
      label: 'Request a table',
    },
    footerColumns: [
      {
        title: 'Eat',
        items: [
          { label: 'Menu', href: '/menu' },
          { label: 'Request a table', href: '/reserve' },
          { label: 'Private events', href: '/private-events' },
        ],
      },
      {
        title: 'The cafe',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Visit', href: '/visit' },
          { label: 'Sourcing & allergens', href: '/disclosure' },
        ],
      },
    ],
    legalText: '© Marigold Table. Menus change with the market.',
  }),
  layouts: [
    {
      name: 'Marigold Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Breakfast and lunch, cooked close to the garden.',
            body: 'Marigold Table is a thirty-two-seat cafe with a short menu written every Sunday from the week\u2019s market list. When something is gone, it is gone — we would rather 86 a dish than serve a tired version of it.',
            link: lnk('/menu', 'See today\u2019s menu'),
            media: lnk('/starter-assets/marigold-hero.svg', 'A plated dish with rising steam'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-menu-preview',
          'publisher.service-list',
          shell({
            title: 'On the board this week',
            body: 'A taste of the menu — the full board lives on the menu page.',
            service1Name: 'Marigold eggs',
            service1Description: 'Soft-scrambled on grilled bread with herb oil and flaky salt.',
            service1Price: '$13',
            service2Name: 'Market grain bowl',
            service2Description:
              'The week\u2019s grains and roasted vegetables, green sauce, a jammy egg.',
            service2Price: '$15',
            service3Name: 'Tomato soup, grilled cheese',
            service3Description: 'The winter pairing, while the preserved tomatoes last.',
            service3Price: '$14',
            background: 'surface',
          }),
        ),
        blk(
          'home-hours',
          'publisher.business-hours',
          shell({
            title: 'Hours',
            body: 'Kitchen closes thirty minutes before the room does.',
            tuesdayHours: '8:00 AM – 3:00 PM',
            wednesdayHours: '8:00 AM – 3:00 PM',
            thursdayHours: '8:00 AM – 3:00 PM',
            fridayHours: '8:00 AM – 3:00 PM',
            saturdayHours: '9:00 AM – 3:00 PM',
            sundayHours: '9:00 AM – 2:00 PM',
          }),
        ),
        blk(
          'home-journal',
          'publisher.hero-media',
          shell({
            title: 'From the kitchen journal',
            body: 'Why the menu is written on Sundays, and other notes from the pass.',
            media: lnk('/starter-assets/marigold-table.svg', 'A set cafe table'),
            link: lnk('/articles/menu-written-on-sundays', 'Read the journal'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Marigold Menu',
      path: '/menu',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'menu-hero',
          'publisher.hero',
          shell({
            title: 'The menu',
            body: 'Written Sunday night from the market list. Prices include tax on coffee and tea because life is short.',
            media: lnk('/starter-assets/marigold-menu.svg', 'Menu artwork'),
            alignment: 'center',
            width: 'standard',
          }),
        ),
        blk(
          'menu-mains',
          'publisher.service-list',
          shell({
            title: 'Mains',
            service1Name: 'Marigold eggs',
            service1Description: 'Soft-scrambled on grilled bread with herb oil and flaky salt.',
            service1Price: '$13',
            service2Name: 'Market grain bowl',
            service2Description:
              'The week\u2019s grains and roasted vegetables, green sauce, a jammy egg.',
            service2Price: '$15',
            service3Name: 'Chicken & herb sandwich',
            service3Description: 'Roasted chicken, green sauce, pickled onion, on the house roll.',
            service3Price: '$16',
            service4Name: 'Tomato soup, grilled cheese',
            service4Description: 'Preserved summer tomatoes; the cheese is the sharp one.',
            service4Price: '$14',
            width: 'standard',
          }),
        ),
        blk(
          'menu-sides',
          'publisher.service-list',
          shell({
            title: 'Sides & sweets',
            service1Name: 'Grilled bread & jam',
            service1Description: 'The season\u2019s preserves — ask what is open.',
            service1Price: '$6',
            service2Name: 'Marigold cake',
            service2Description: 'Olive oil, citrus, and the flower on top when they are in.',
            service2Price: '$8',
            service3Name: 'Coffee, bottomless before 9',
            service3Description: 'Roasted in-state; the pot is on the counter.',
            service3Price: '$4',
            width: 'standard',
            background: 'surface',
          }),
        ),
        blk(
          'menu-allergen-note',
          'publisher.callout',
          shell({
            title: 'Allergies',
            body: 'The kitchen handles wheat, eggs, dairy, nuts, and shellfish. The ingredient book lives at the counter — and our sourcing and allergen disclosure is published on this site, under Sourcing & Allergens.',
            tone: 'info',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Marigold Visit',
      path: '/visit',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'visit-hero',
          'publisher.hero',
          shell({
            title: 'Visit',
            body: 'Thirty-two seats, a counter for six, and a patio when the weather behaves.',
            media: lnk('/starter-assets/marigold-table.svg', 'A set cafe table'),
          }),
        ),
        blk(
          'visit-hours',
          'publisher.business-hours',
          shell({
            title: 'Hours',
            tuesdayHours: '8:00 AM – 3:00 PM',
            wednesdayHours: '8:00 AM – 3:00 PM',
            thursdayHours: '8:00 AM – 3:00 PM',
            fridayHours: '8:00 AM – 3:00 PM',
            saturdayHours: '9:00 AM – 3:00 PM',
            sundayHours: '9:00 AM – 2:00 PM',
          }),
        ),
        blk(
          'visit-contact',
          'publisher.contact-info',
          shell({
            title: 'Find us',
            phone: '(555) 014-7730',
            email: 'hello@marigold.example',
            address:
              '14 Garden Row — corner of Garden & 5th. Street parking on 5th; the bike rack is by the patio.',
          }),
        ),
      ],
    },
    {
      name: 'Marigold Private Events',
      path: '/private-events',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'events-hero',
          'publisher.hero',
          shell({
            title: 'Private events',
            body: 'The whole room, after hours: thirty-two seats, the patio, and a menu written for the occasion with the same market rules as lunch.',
            link: lnk('/reserve', 'Ask about a date'),
          }),
        ),
        blk(
          'events-body',
          'publisher.rich-content',
          shell({
            title: 'How it works',
            body: 'Evening buyouts run Thursday through Saturday. We plan the menu with you two weeks out, staff the room with our own crew, and keep the ingredient book open for your guests with allergies. Pricing is per-person and in writing before anything is held; a date is held when the deposit lands, and we will tell you plainly if your date is already spoken for.',
          }),
        ),
        blk(
          'events-faq',
          'publisher.faq',
          shell({
            title: 'Event questions',
            question1: 'How many guests fit?',
            answer1: 'Thirty-two seated, forty standing on the patio in good weather.',
            question2: 'Can we bring a cake?',
            answer2: 'Yes — or our baker will make one. Tell us about allergies either way.',
            question3: 'Is the date held by asking?',
            answer3:
              'No. A date is held when the deposit lands; until then we will tell you honestly if someone else is circling it.',
          }),
        ),
      ],
    },
    {
      name: 'Marigold Reserve',
      path: '/reserve',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'reserve-hero',
          'publisher.hero',
          shell({
            title: 'Request a table',
            body: 'Send the request and a person — usually Tom — writes back to confirm. A request is not a booking until we confirm it.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('reserve-form', reservationForm, { width: 'standard' }),
      ],
    },
    notFoundLayout({
      brand: 'Marigold Table',
      voice:
        'That page is not on the menu. Head back to the homepage, or check today\u2019s board — everything we serve is listed there.',
    }),
  ],
  forms: [reservationForm],
}
