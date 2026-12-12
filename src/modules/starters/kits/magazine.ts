import type { StarterDefinition } from '../contracts'
import { blk, kitGlobals, legalPages, lnk, mediaDef, notFoundLayout, shell } from './shared'

/**
 * Magazine flagship kit — The Slow Review.
 *
 * Journey (draft §6.6): cover story -> section fronts -> newsletter
 * signup. An editorial kit distinct from the civic publication
 * starter: a food & culture magazine with sections, an issue
 * archive, and a corrections policy printed where readers can find
 * it.
 */

export const magazineStarter: StarterDefinition = {
  id: 'magazine',
  name: 'The Slow Review',
  archetype: 'magazine',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A food & culture magazine: cover story, section fronts, an issue archive, and a newsletter — published slowly, corrected openly.',
  description:
    'Magazine flagship kit. Readers land on the cover story, browse section fronts, and join the newsletter through the platform route. Serif-led editorial art direction in ink and persimmon, with standards and corrections published as a first-class page.',
  features: [
    'Cover story and section-front page family',
    'Issue archive pattern with honest back-issue notes',
    'Newsletter signup through the platform subscribe route',
    'Standards & corrections page (the magazine\u2019s trust contract)',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: [],
    optionalModules: ['newsletter', 'media-studio'],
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
      { label: 'Latest', href: '/articles' },
      { label: 'Sections', href: '/sections' },
      { label: 'Issues', href: '/issues' },
      { label: 'About', href: '/about' },
      { label: 'Subscribe', href: '/subscribe' },
    ],
    footer: [
      { label: 'Latest', href: '/articles' },
      { label: 'Issues', href: '/issues' },
      { label: 'Standards & Corrections', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'The Slow Review',
    siteDescription: 'Food & culture, published slowly and corrected openly.',
    footerText: 'The Slow Review. Reader-supported; no advertiser has ever seen a draft.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f8f5ef',
      'color.surface': '#ffffff',
      'color.ink': '#262019',
      'color.accent': '#9a3412',
      'color.focus': '#9a3412',
      'color.muted': '#6d6357',
      'typography.body': 'Georgia, serif',
      'typography.display': 'Georgia, serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '0px',
      'widths.content': '64rem',
      'shadows.card': 'none',
      'motion.duration': '0ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-slowreview-hero',
      title: 'Slow Review cover composition',
      filename: 'slowreview-hero.svg',
      altText: 'An editorial cover layout with a large serif initial and a persimmon block.',
      description: 'Original cover composition for The Slow Review homepage.',
    }),
    mediaDef({
      id: 'media-slowreview-issues',
      title: 'Slow Review issue stack',
      filename: 'slowreview-issues.svg',
      kind: 'graphic',
      altText: 'A stack of past issues, one spine in persimmon.',
      description: 'Issue-stack artwork for the archive pages.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-slowreview-plate',
      title: 'Slow Review plate study',
      filename: 'slowreview-plate.svg',
      altText: 'A plate with a persimmon eye motif, drawn flat.',
      description: 'Food-section artwork in the Review\u2019s hand.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-slowreview-market',
      title: 'Slow Review market stall',
      filename: 'slowreview-market.svg',
      altText: 'A market stall awning over rounds of produce.',
      description: 'Market artwork for the food section front.',
    }),
  ],
  members: [
    {
      email: 'ada@slowreview.example',
      displayName: 'Ada Lindqvist',
      handle: 'ada-lindqvist',
      bio: 'Editor. Believes a magazine should be slower than the news and longer than the moment.',
      roleTitle: 'Editor',
    },
    {
      email: 'theo@slowreview.example',
      displayName: 'Theo Marchetti',
      handle: 'theo-marchetti',
      bio: 'Food writer. Cooks everything he writes about, twice, before a word is filed.',
      roleTitle: 'Food Writer',
    },
  ],
  pages: [
    {
      title: 'About The Slow Review',
      slug: 'about',
      canonicalPath: '/about',
      summary:
        'A quarterly magazine of food & culture, and the weekly letter that keeps it company.',
      body: '## The magazine\n\nThe Slow Review publishes four issues a year and one letter a week. The issues are long: essays, reported pieces, and recipes that assume the reader cooks. The letter is short: what is in season, what we are reading, and one thing worth cooking this weekend.\n\nWe are reader-supported, which is a business model and an editorial policy at once — the people we answer to are the people reading.\n\n### The name\n\nSlow is not nostalgia. It is a production standard: pieces are edited at least twice, recipes are cooked at least twice, and nothing runs because the calendar demanded it.',
      status: 'published',
    },
    {
      title: 'Standards & Corrections',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary:
        'How the Review is funded, what we will not take money for, and how errors are fixed.',
      body: '## Standards & corrections\n\n### Funding\n\nThe Slow Review is funded by subscriptions and single-issue sales. We do not run advertising, sponsored content, or affiliate roundups presented as editorial. When a piece mentions a product, the writer bought it or the disclosure in the piece says otherwise.\n\n### Review copies & meals\n\nWriters pay for their own meals and ingredients. Review copies of books are donated after review. Trips are not accepted from subjects.\n\n### Corrections\n\nErrors are corrected in the piece, with a dated note at the point of error, and logged on this page\u2019s companion record each issue. A magazine that hides its corrections is asking to be trusted on faith; we would rather be trusted on evidence.',
      status: 'published',
    },
    ...legalPages({
      brand: 'The Slow Review',
      contactEmail: 'letters@slowreview.example',
      note: 'Letters to the editor are kept with the issue they respond to, and may be published in excerpt with the writer\u2019s name unless the letter asks otherwise.',
    }),
  ],
  articles: [
    {
      title: 'The Case for Cooking the Recipe Twice',
      slug: 'cook-the-recipe-twice',
      canonicalPath: '/articles/cook-the-recipe-twice',
      summary:
        'Every recipe in this magazine is cooked twice before publication. Here is what the second cooking catches.',
      body: 'The first cooking of a recipe tells you whether it works. The second tells you whether it works for a stranger: the step you did by instinct and forgot to write down, the pan size you assumed, the seasoning you adjusted without noticing.\n\nOur standard is two full cookings, the second by a different cook working only from the written draft. The gap between the two plates is the most honest edit a recipe can get.\n\nIt costs the magazine time. It saves readers the particular disappointment of a recipe that fails at 7 p.m. with guests arriving at eight — a disappointment we consider a breach of contract.',
      tags: ['food', 'standards'],
      publishedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'In Praise of the Regional Cookbook',
      slug: 'regional-cookbook',
      canonicalPath: '/articles/regional-cookbook',
      summary:
        'Church-basement and junior-league cookbooks are the most honest food writing America produces.',
      body: 'The great unsung literature of American food is spiral-bound. Regional cookbooks — compiled by church groups, school fundraisers, and junior leagues — record what people actually cooked, in the quantities they actually cooked it, with headnotes like "Aunt Dot brings this to every reunion and there is never any left."\n\nThey are not aspirational. Nobody\u2019s brand is being built. The recipes carry the marks of use: substitutions for what the store had, timings learned from ovens that ran hot.\n\nOur archive project collects and indexes them, county by county, before the spiral bindings give out. If your family has one going soft in a drawer, the magazine would like to hear from you.',
      tags: ['food', 'culture'],
      publishedAt: new Date(Date.now() - 86400000 * 13).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'What the Market Taught Us This Year',
      slug: 'market-taught-us',
      canonicalPath: '/articles/market-taught-us',
      summary:
        'A year of Saturday markets, distilled: the stalls, the seasons, and the great tomato reckoning.',
      body: 'We spent a year shopping the Saturday market with a notebook instead of a list. The notebook filled with prices, weather, arguments about peaches, and one long-running feud between two honey vendors that we are not foolish enough to adjudicate in print.\n\nThe lesson that survived the year is simple: the market is a newspaper. It reports what the weather did, what fuel costs, which farm hired and which one lost a hand to a better-paying job — all of it priced in vegetables.\n\nNext year we shop the winter market, where the news is storage crops and the coffee line is the letters page.',
      tags: ['food', 'reporting'],
      publishedAt: new Date(Date.now() - 86400000 * 27).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Slow Review Essay Template',
      path: '__template__/essay',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-essay-hero',
          'publisher.hero',
          shell({
            title: 'Essay title',
            body: 'The standfirst: one paragraph that earns the next twenty minutes.',
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-essay-body',
          'publisher.rich-content',
          shell({ title: 'The piece', body: 'Edited twice, cooked twice where applicable.' }),
        ),
        blk(
          'tpl-essay-quote',
          'publisher.pull-quote',
          shell({
            title: '',
            body: 'The sentence the piece will be quoted by.',
            attribution: 'From the essay',
          }),
        ),
      ],
    },
    {
      name: 'Slow Review Section Front Template',
      path: '__template__/section-front',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-section-hero',
          'publisher.hero',
          shell({
            title: 'Section name',
            body: 'What this section covers, and what it pointedly does not.',
          }),
        ),
        blk(
          'tpl-section-latest',
          'publisher.query-list',
          shell({
            title: 'Latest in this section',
            query: { collection: 'content', limit: 6, sort: 'newest' },
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Cover Story',
      path: '__pattern__/cover-story',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-cover',
          'publisher.hero-media',
          shell({
            title: 'The cover story',
            body: 'The lead piece of the current issue, presented the way the print cover presents it.',
            media: lnk('/starter-assets/slowreview-hero.svg', 'Cover composition'),
            link: lnk('/articles/cook-the-recipe-twice', 'Read the cover story'),
            emphasis: 'bold',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Issue Archive Row',
      path: '__pattern__/issue-archive-row',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-issues',
          'publisher.hero-media',
          shell({
            title: 'Back issues',
            body: 'Every issue stays in print digitally. Back issues are sold at the cover price they carried — no scarcity games.',
            media: lnk('/starter-assets/slowreview-issues.svg', 'A stack of past issues'),
            link: lnk('/issues', 'Browse the archive'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Letter Signup Band',
      path: '__pattern__/letter-signup-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-letter',
          'publisher.newsletter-cta',
          shell({
            title: 'The Sunday letter',
            body: 'What is in season, what we are reading, and one thing worth cooking this weekend.',
            link: lnk('/subscribe', 'Get the letter'),
            alignment: 'center',
            width: 'standard',
            variant: 'contained',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'slowreview',
    brand: 'The Slow Review',
    tagline: 'Food & culture, slowly.',
    announcement: {
      message: 'The winter issue is out: cooking, twice.',
      ctaLabel: 'Read the cover story',
      href: '/articles/cook-the-recipe-twice',
    },
    nav: [
      { label: 'Latest', href: '/articles' },
      { label: 'Sections', href: '/sections' },
      { label: 'Issues', href: '/issues' },
      { label: 'About', href: '/about' },
    ],
    cta: {
      title: 'Read slower',
      body: 'Four issues a year, one letter a week, no noise.',
      href: '/subscribe',
      label: 'Subscribe',
    },
    footerColumns: [
      {
        title: 'Read',
        items: [
          { label: 'Latest', href: '/articles' },
          { label: 'Sections', href: '/sections' },
          { label: 'Issues', href: '/issues' },
        ],
      },
      {
        title: 'The magazine',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Standards & corrections', href: '/disclosure' },
          { label: 'Subscribe', href: '/subscribe' },
        ],
      },
    ],
    legalText: '© The Slow Review. Reader-supported since the first issue.',
  }),
  layouts: [
    {
      name: 'Slow Review Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-cover',
          'publisher.hero-media',
          shell({
            title: 'The Case for Cooking the Recipe Twice',
            body: 'The cover story of the winter issue: what the second cooking catches, and why a magazine owes its readers that hour.',
            media: lnk('/starter-assets/slowreview-hero.svg', 'Cover composition'),
            link: lnk('/articles/cook-the-recipe-twice', 'Read the cover story'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-latest',
          'publisher.query-list',
          shell({
            title: 'Latest pieces',
            body: 'Essays and reporting from the current season.',
            query: { collection: 'content', limit: 3, sort: 'newest' },
            background: 'surface',
          }),
        ),
        blk(
          'home-sections-link',
          'publisher.hero-media',
          shell({
            title: 'Sections',
            body: 'Food, culture, and the market — three fronts, each with its own standards.',
            media: lnk('/starter-assets/slowreview-market.svg', 'A market stall'),
            link: lnk('/sections', 'Browse the sections'),
            variant: 'split',
          }),
        ),
        blk(
          'home-letter',
          'publisher.newsletter-cta',
          shell({
            title: 'The Sunday letter',
            body: 'One short letter a week. The magazine is quarterly; the letter keeps the conversation warm.',
            link: lnk('/subscribe', 'Get the letter'),
            alignment: 'center',
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Slow Review Sections',
      path: '/sections',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'sections-hero',
          'publisher.hero',
          shell({
            title: 'Sections',
            body: 'Three fronts. Food is cooked before it is written; culture is reported before it is judged; the market is covered like a newspaper, because it is one.',
          }),
        ),
        blk(
          'sections-food',
          'publisher.hero-media',
          shell({
            title: 'Food',
            body: 'Recipes cooked twice, kitchens reported from inside, and the regional cookbook archive.',
            media: lnk('/starter-assets/slowreview-plate.svg', 'A plate study'),
            link: lnk('/articles/cook-the-recipe-twice', 'Latest in Food'),
            variant: 'split',
          }),
        ),
        blk(
          'sections-culture',
          'publisher.hero-media',
          shell({
            title: 'Culture',
            body: 'The books, rooms, and rituals around the table — including the spiral-bound literature of the church-basement cookbook.',
            media: lnk('/starter-assets/slowreview-issues.svg', 'A stack of past issues'),
            link: lnk('/articles/regional-cookbook', 'Latest in Culture'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Slow Review Issues',
      path: '/issues',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'issues-hero',
          'publisher.hero',
          shell({
            title: 'Issues',
            body: 'Four a year. Every issue stays available at the price it carried — a back issue is a book, not a collectible.',
            media: lnk('/starter-assets/slowreview-issues.svg', 'A stack of past issues'),
          }),
        ),
        blk(
          'issues-list',
          'publisher.service-list',
          shell({
            title: 'The archive',
            body: 'Issue contents are summarized honestly; the full table of contents is in each issue.',
            service1Name: 'Winter — Cooking, Twice',
            service1Description:
              'The cover story on recipe standards, the market year in review, and the winter store cupboard.',
            service1Price: 'Current issue',
            service2Name: 'Autumn — The Regional Cookbook',
            service2Description:
              'The archive project, a defense of spiral binding, and harvest preserving.',
            service2Price: 'Back issue',
            service3Name: 'Summer — The Market',
            service3Description: 'A season at the Saturday market, stall by stall.',
            service3Price: 'Back issue',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'The Slow Review',
      voice:
        'That page is not in this issue — or any issue. Head back to the homepage; the cover story is worth the trip.',
    }),
  ],
}
