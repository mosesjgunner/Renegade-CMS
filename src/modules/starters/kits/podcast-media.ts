import type { StarterDefinition } from '../contracts'
import { blk, kitGlobals, legalPages, lnk, mediaDef, notFoundLayout, shell } from './shared'

/**
 * Podcast & media flagship kit — Signal & Story.
 *
 * Journey (draft §6.5): episode player -> show notes -> subscribe.
 * Built on the media-studio module: episode pages carry the player
 * blocks, notes are real articles, and sponsorship is disclosed on
 * its own page the way a trustworthy show does it.
 */

export const podcastMediaStarter: StarterDefinition = {
  id: 'podcast-media',
  name: 'Signal & Story',
  archetype: 'podcast',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A podcast site with episode pages, full show notes, a proper subscribe page, and sponsorship disclosure in plain sight.',
  description:
    'Podcast flagship kit. Listeners land on an episode, read real show notes, and subscribe through the platform route. Deep violet-on-bone art direction built around the waveform, and a disclosure page that treats listeners like adults.',
  features: [
    'Episode page family with player and playlist blocks (media-studio)',
    'Show notes published as full articles',
    'Subscribe page family through the platform route',
    'Sponsorship and affiliate disclosure, in plain language',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['media-studio'],
    optionalModules: ['newsletter'],
    requiredCollections: [
      'sites',
      'members',
      'profiles',
      'publications',
      'media-assets',
      'content',
      'page-layouts',
    ],
    optionalProviders: [],
  },
  navigation: {
    primary: [
      { label: 'Episodes', href: '/episodes' },
      { label: 'Show Notes', href: '/articles' },
      { label: 'Subscribe', href: '/subscribe' },
      { label: 'About the Show', href: '/about' },
    ],
    footer: [
      { label: 'Episodes', href: '/episodes' },
      { label: 'Subscribe', href: '/subscribe' },
      { label: 'Sponsorship Disclosure', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Signal & Story',
    siteDescription: 'Long conversations about how things actually get made.',
    footerText: 'Signal & Story. Independent and listener-supported; sponsors disclosed, always.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f2f0eb',
      'color.surface': '#ffffff',
      'color.ink': '#17141f',
      'color.accent': '#6d28d9',
      'color.focus': '#6d28d9',
      'color.muted': '#5f5a6e',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
      'spacing.relaxed': '3rem',
      'radii.normal': '0.5rem',
      'widths.content': '72rem',
      'shadows.card': 'none',
      'motion.duration': '100ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-signal-hero',
      title: 'Signal & Story waveform arcs',
      filename: 'signal-hero.svg',
      altText: 'A microphone under concentric violet sound arcs.',
      description: 'Original waveform artwork for the Signal & Story homepage hero.',
    }),
    mediaDef({
      id: 'media-signal-wave',
      title: 'Signal & Story episode waveform',
      filename: 'signal-wave.svg',
      altText: 'A violet audio waveform across the page.',
      description: 'Waveform artwork for episode pages.',
    }),
    mediaDef({
      id: 'media-signal-mark',
      title: 'Signal & Story badge',
      filename: 'signal-mark.svg',
      kind: 'graphic',
      altText: 'A microphone mark inside a dark round badge.',
      description: 'Signal & Story badge used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-signal-desk',
      title: 'Signal & Story studio desk',
      filename: 'signal-desk.svg',
      altText: 'Two seats at a recording desk, drawn simply.',
      description: 'Studio desk artwork for the about page.',
    }),
  ],
  members: [
    {
      email: 'priya@signal.example',
      displayName: 'Priya Nair',
      handle: 'priya-nair',
      bio: 'Host. Former radio producer; asks the second question, the one after the polite one.',
      roleTitle: 'Host',
    },
    {
      email: 'dan@signal.example',
      displayName: 'Dan Whitfield',
      handle: 'dan-whitfield',
      bio: 'Producer and editor. Cuts the ums, keeps the pauses that mean something.',
      roleTitle: 'Producer',
    },
  ],
  pages: [
    {
      title: 'About Signal & Story',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'A long-form interview show about how things actually get made.',
      body: '## The show\n\nSignal & Story is a weekly interview show about work: the people who build, fix, grow, and organize things, asked how it actually goes — not the keynote version.\n\nEpisodes run long on purpose. The interesting answer is rarely the first one, and the pauses are part of the record; we cut the ums and keep the thinking.\n\n### How it is made\n\nRecorded in one sitting, edited by a human, transcribed for every episode. Show notes carry the links and the corrections, because a show that will not correct itself is just advertising with better audio.',
      status: 'published',
    },
    {
      title: 'Sponsorship & Affiliate Disclosure',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'Who pays, what they get, and what they never get.',
      body: '## Sponsorship disclosure\n\n### How the show is funded\n\nSignal & Story is funded by listener support and a small number of sponsors, named at the top of every episode they support. This page is the standing record of how that works.\n\n### What sponsors get\n\nA clearly marked read, in the host\u2019s own words, from a brief the host can edit. Sponsors never hear an episode before publication, never choose guests, and never see questions in advance.\n\n### Affiliates\n\nSome links in show notes are affiliate links. They are marked as such on the page, every time, and they never change what we recommend — only whether the show earns a small commission when a listener buys.\n\n### Corrections\n\nErrors are corrected in the show notes of the episode concerned, with the correction dated. The audio is not silently re-edited.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Signal & Story',
      contactEmail: 'desk@signal.example',
      note: 'Listener mail is read by the producer and kept with the episode it concerns, so follow-ups and corrections stay attached to the record.',
    }),
  ],
  articles: [
    {
      title: 'Show Notes: The Night Baker (Ep. 41)',
      slug: 'ep41-night-baker',
      canonicalPath: '/articles/ep41-night-baker',
      summary:
        'Marta Ellison has baked bread at 2 a.m. for nineteen years. We asked her what the night teaches that the day cannot.',
      body: 'Marta Ellison runs a bakery that opens at six and starts at midnight. This episode is about the economics of freshness, the sociology of the night shift, and why she still proofs by hand.\n\n### Chapters\n\n- 00:00 — The first hour: ovens, lists, and radio\n- 14:20 — What a bakery throws away, and what it refuses to\n- 31:45 — Hiring for nights: the interview question that matters\n- 48:10 — The regulars who arrive before the sign flips\n\n### Links from the conversation\n\nMarta\u2019s bakery publishes its day-old bread program through the food bank in her county — the model she describes at 31:45 is documented in her own words on the bakery\u2019s site.\n\nNo sponsor read appears in this episode.',
      tags: ['show-notes', 'work'],
      publishedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Show Notes: The Last Lighthouse Mechanic (Ep. 40)',
      slug: 'ep40-lighthouse-mechanic',
      canonicalPath: '/articles/ep40-lighthouse-mechanic',
      summary:
        'Tom Okafor maintains lights that ships still steer by. A conversation about maintaining things meant to outlast you.',
      body: 'Tom Okafor is one of a handful of mechanics who still service rotating lighthouse optics. We talked about spare parts for machines older than his grandfather, and about writing maintenance notes for a successor he will never meet.\n\n### Chapters\n\n- 00:00 — Climbing the tower: the kit bag and the checklist\n- 18:05 — Parts that no longer exist, and making them\n- 36:30 — The logbook tradition: notes to the future\n- 52:15 — Automation, and what it should never take\n\n### Corrections\n\nIn the episode we said the light Tom services was built in 1911; the correct year is 1909. Corrected here on publication day, per the show\u2019s disclosure policy.',
      tags: ['show-notes', 'craft'],
      publishedAt: new Date(Date.now() - 86400000 * 9).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Show Notes: The Index Card System (Ep. 39)',
      slug: 'ep39-index-cards',
      canonicalPath: '/articles/ep39-index-cards',
      summary:
        'A historian, forty years of index cards, and a filing system that has outlived four computers.',
      body: 'Dr. Ruth Adler has kept her research on index cards for forty years — through four computers, two floods, and one very confident attempt to digitize her in 2009. This episode is a defense of slow tools, made by someone who has tested the alternative.\n\n### Chapters\n\n- 00:00 — The card wall: what forty years looks like\n- 12:40 — Why the 2009 digitization failed, honestly assessed\n- 29:55 — Retrieval: finding a card in under a minute\n- 44:00 — What the cards cannot do, conceded cheerfully\n\n### Links from the conversation\n\nRuth\u2019s description of her cross-referencing scheme is the clearest two minutes in the episode; it starts at 29:55.',
      tags: ['show-notes', 'research'],
      publishedAt: new Date(Date.now() - 86400000 * 16).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Signal Episode Page Template',
      path: '__template__/episode-page',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-episode-player',
          'publisher.playlist',
          shell({
            title: 'Episode title',
            body: 'The player and the episode, with chapters in the notes below.',
          }),
        ),
        blk(
          'tpl-episode-notes',
          'publisher.rich-content',
          shell({
            title: 'Show notes',
            body: 'Chapters, links, and corrections — dated, per the disclosure policy.',
          }),
        ),
      ],
    },
    {
      name: 'Signal Season Index Template',
      path: '__template__/season-index',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-season-hero',
          'publisher.hero',
          shell({
            title: 'Season index',
            body: 'Every episode in the season, newest first, notes attached.',
            link: lnk('/articles', 'Read the show notes'),
          }),
        ),
        blk(
          'tpl-season-latest',
          'publisher.query-list',
          shell({
            title: 'Latest notes',
            body: 'The most recent show notes from this season.',
            query: { collection: 'content', limit: 6, sort: 'newest' },
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Latest Episode Spotlight',
      path: '__pattern__/latest-episode',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-latest-episode',
          'publisher.playlist',
          shell({
            title: 'Latest episode',
            body: 'Ep. 41 — The Night Baker. Nineteen years of 2 a.m. starts, and what the night teaches.',
            link: lnk('/articles/ep41-night-baker', 'Read the show notes'),
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Subscribe Band',
      path: '__pattern__/subscribe-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-subscribe',
          'publisher.newsletter-cta',
          shell({
            title: 'Get the show by email',
            body: 'One email per episode: the notes, the chapters, and the corrections, without an algorithm in between.',
            link: lnk('/subscribe', 'Subscribe'),
            alignment: 'center',
            width: 'standard',
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Back Catalog Query',
      path: '__pattern__/back-catalog',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-catalog',
          'publisher.query-list',
          shell({
            title: 'From the back catalog',
            body: 'Older conversations, still worth the hour.',
            query: { collection: 'content', limit: 4, sort: 'newest' },
            width: 'standard',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'signal',
    brand: 'Signal & Story',
    tagline: 'Long conversations about work.',
    announcement: {
      message: 'Ep. 41 is out: The Night Baker.',
      ctaLabel: 'Read the show notes',
      href: '/articles/ep41-night-baker',
    },
    nav: [
      { label: 'Episodes', href: '/episodes' },
      { label: 'Show Notes', href: '/articles' },
      { label: 'Subscribe', href: '/subscribe' },
      { label: 'About', href: '/about' },
    ],
    cta: {
      title: 'Never miss an episode',
      body: 'One email per episode, notes included.',
      href: '/subscribe',
      label: 'Subscribe',
    },
    footerColumns: [
      {
        title: 'Listen',
        items: [
          { label: 'Episodes', href: '/episodes' },
          { label: 'Show notes', href: '/articles' },
          { label: 'Subscribe', href: '/subscribe' },
        ],
      },
      {
        title: 'The show',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Sponsorship disclosure', href: '/disclosure' },
        ],
      },
    ],
    legalText: '© Signal & Story. Sponsors disclosed, always.',
  }),
  layouts: [
    {
      name: 'Signal Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'How things actually get made.',
            body: 'Signal & Story is a weekly interview show about work — the bakers, mechanics, historians, and builders who know a thing from the inside, asked how it really goes.',
            link: lnk('/episodes', 'Browse episodes'),
            media: lnk('/starter-assets/signal-hero.svg', 'Microphone under sound arcs'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-latest',
          'publisher.playlist',
          shell({
            title: 'Latest episode',
            body: 'Ep. 41 — The Night Baker. Nineteen years of 2 a.m. starts, and what the night teaches that the day cannot.',
            link: lnk('/articles/ep41-night-baker', 'Read the show notes'),
            variant: 'split',
          }),
        ),
        blk(
          'home-notes',
          'publisher.query-list',
          shell({
            title: 'Recent show notes',
            body: 'Chapters, links, and corrections for the latest conversations.',
            query: { collection: 'content', limit: 3, sort: 'newest' },
            background: 'surface',
          }),
        ),
        blk(
          'home-subscribe',
          'publisher.newsletter-cta',
          shell({
            title: 'Get the show by email',
            body: 'One email per episode. No algorithm in between, no sponsor in the subject line.',
            link: lnk('/subscribe', 'Subscribe'),
            alignment: 'center',
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Signal Episodes',
      path: '/episodes',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'episodes-hero',
          'publisher.hero',
          shell({
            title: 'Episodes',
            body: 'Every conversation, newest first. Each episode carries full show notes with chapters and corrections.',
            media: lnk('/starter-assets/signal-wave.svg', 'Episode waveform'),
          }),
        ),
        blk(
          'episodes-featured',
          'publisher.playlist',
          shell({
            title: 'Start here',
            body: 'Ep. 40 — The Last Lighthouse Mechanic. Maintaining things meant to outlast you.',
            link: lnk('/articles/ep40-lighthouse-mechanic', 'Read the show notes'),
          }),
        ),
        blk(
          'episodes-catalog',
          'publisher.query-list',
          shell({
            title: 'All show notes',
            body: 'The written record of every episode.',
            query: { collection: 'content', limit: 10, sort: 'newest' },
          }),
        ),
      ],
    },
    {
      name: 'Signal Start Here',
      path: '/start-here',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'start-hero',
          'publisher.hero',
          shell({
            title: 'New here? Start with these three.',
            body: 'The show is free and stays free. These three conversations are the ones listeners send to friends — then subscribe by email or in any podcast app for the rest.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        blk(
          'start-episodes',
          'publisher.playlist',
          shell({
            title: 'The starter set',
            body: 'Ep. 41 The Night Baker · Ep. 40 The Last Lighthouse Mechanic · Ep. 39 The Index Card System.',
            link: lnk('/episodes', 'Browse all episodes'),
            width: 'standard',
          }),
        ),
        blk(
          'subscribe-letter',
          'publisher.newsletter-cta',
          shell({
            title: 'The notes-first edition',
            body: 'One email per episode: chapters, links, and corrections. Unsubscribe in one click, forever, no guilt copy.',
            link: lnk('/subscribe', 'Subscribe by email'),
            alignment: 'center',
            width: 'standard',
            variant: 'contained',
          }),
        ),
        blk(
          'subscribe-support',
          'publisher.rich-content',
          shell({
            title: 'Listener support',
            body: 'Listeners who support the show keep it independent. Sponsors are few, named, and governed by the disclosure published on this site — read it before you ever wonder who pays for what.',
            width: 'standard',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'Signal & Story',
      voice:
        'That page is dead air — it does not exist on this site. Head back to the homepage, or browse the episodes; every conversation is listed there.',
    }),
  ],
}
