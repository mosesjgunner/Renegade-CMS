import type { StarterDefinition } from '../contracts'
import { blk, kitGlobals, legalPages, lnk, mediaDef, notFoundLayout, shell } from './shared'

/**
 * Retail storefront flagship kit — Fern & Field Supply.
 *
 * Journey (draft §6.7): catalog -> product -> cart/checkout. The
 * kit's products install through the commerce pipeline; the store
 * copy makes no stock promises the catalog cannot keep, and the
 * shipping/returns posture is published as a page.
 */

export const retailStorefrontStarter: StarterDefinition = {
  id: 'retail-storefront',
  name: 'Fern & Field Supply',
  archetype: 'retail',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A garden-supply storefront with a real product catalog, cart and checkout, seasonal guides, and published shipping and returns terms.',
  description:
    'Retail flagship kit. Shoppers browse the catalog, read the product, and check out through the platform commerce routes. Field-green art direction with crate-and-leaf artwork; the store sells tools and supplies it can describe honestly, and publishes its shipping and returns posture as a page.',
  features: [
    'Product catalog installed through the commerce pipeline',
    'Storefront, cart, and checkout via the platform commerce routes',
    'Seasonal growing guides as store articles',
    'Shipping & returns published as a first-class disclosure page',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['commerce'],
    optionalModules: ['newsletter', 'media-studio'],
    requiredCollections: [
      'sites',
      'members',
      'profiles',
      'publications',
      'media-assets',
      'content',
      'page-layouts',
      'products',
    ],
    optionalProviders: [],
  },
  navigation: {
    primary: [
      { label: 'Shop', href: '/store' },
      { label: 'Guides', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Cart', href: '/cart' },
    ],
    footer: [
      { label: 'Shop', href: '/store' },
      { label: 'Shipping & Returns', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Fern & Field Supply',
    siteDescription: 'Tools, seed, and supplies for people who grow things.',
    footerText: 'Fern & Field Supply. If we would not use it in our own beds, we do not sell it.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f5f7f2',
      'color.surface': '#ffffff',
      'color.ink': '#1e2b1a',
      'color.accent': '#15803d',
      'color.focus': '#15803d',
      'color.muted': '#5d6b58',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
      'spacing.relaxed': '3rem',
      'radii.normal': '0.5rem',
      'widths.content': '76rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '100ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-fernfield-hero',
      title: 'Fern & Field leaf illustration',
      filename: 'fernfield-hero.svg',
      altText: 'A large green leaf with pale veins.',
      description: 'Original leaf illustration for the Fern & Field storefront hero.',
    }),
    mediaDef({
      id: 'media-fernfield-crates',
      title: 'Fern & Field crates',
      filename: 'fernfield-crates.svg',
      altText: 'Wooden crates arranged in a grid.',
      description: 'Crate artwork for the catalog pages.',
    }),
    mediaDef({
      id: 'media-fernfield-mark',
      title: 'Fern & Field sprout mark',
      filename: 'fernfield-mark.svg',
      kind: 'graphic',
      altText: 'A two-leaf sprout over a soil line.',
      description: 'Fern & Field sprout mark used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-fernfield-tools',
      title: 'Fern & Field hand tools',
      filename: 'fernfield-tools.svg',
      altText: 'Three hand tools with wooden handles.',
      description: 'Hand-tool artwork for product and guide pages.',
    }),
  ],
  members: [
    {
      email: 'wren@fernfield.example',
      displayName: 'Wren Castellano',
      handle: 'wren-castellano',
      bio: 'Owner. Grew up in a nursery family; still does the seed germination tests herself.',
      roleTitle: 'Owner',
    },
    {
      email: 'sam@fernfield.example',
      displayName: 'Sam Oduya',
      handle: 'sam-oduya',
      bio: 'Tool bench lead. Sharpens, repairs, and talks people out of tools they do not need.',
      roleTitle: 'Tool Bench Lead',
    },
  ],
  pages: [
    {
      title: 'About Fern & Field Supply',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'A garden supply store run by growers, for growers — tools tested in our own beds.',
      body: '## The store\n\nFern & Field started as the supply counter of a family nursery and outgrew the greenhouse. We sell tools, seed, soil, and supplies to people who grow food and flowers, and we test what we sell in the demonstration beds behind the store.\n\nIf a tool fails our beds, it leaves the shelf, and the product page says why it went. That policy has cost us some popular products and bought us customers who have shopped here for a decade.\n\n### The bench\n\nThe tool bench sharpens, repairs, and adjusts what we sell — free for the life of the tool. Bring in the pruners you bought anywhere; we will sharpen those too, for the bench fee on the services board.',
      status: 'published',
    },
    {
      title: 'Shipping & Returns',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'How orders ship, what seed germination we stand behind, and how returns work.',
      body: '## Shipping & returns\n\n### Shipping\n\nOrders ship within two business days, packed by the same people who staff the counter. Seed ships year-round; live plants and soil ship seasonally and regionally, and the product page says so before you pay — never after.\n\n### Germination promise\n\nSeed is germination-tested by lot, and the test result is printed on the packet. If a packet germinates materially below its printed rate when sown as directed, we replace it or refund it — your choice, no return shipping on seed, ever.\n\n### Tools & supplies\n\nTools carry the bench promise: free sharpening and adjustment for the life of the tool. Anything else can be returned within 30 days, used lightly and honestly; we resell returns at the bench counter as open-box, labeled as such.\n\nThis page is the starter copy the site shipped with; the store replaces it with its executed policies before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Fern & Field Supply',
      contactEmail: 'counter@fernfield.example',
      note: 'Order records are kept with the order so germination and warranty questions can be answered from the lot and the receipt, seasons later.',
    }),
  ],
  articles: [
    {
      title: 'Start With the Soil: A Beginner\u2019s First Bed',
      slug: 'start-with-the-soil',
      canonicalPath: '/articles/start-with-the-soil',
      summary:
        'Before seed, before tools: what a first raised bed actually needs, and what it does not.',
      body: 'Every spring, new growers arrive with a cart full of enthusiasm and a list written by the internet. Here is the shorter, truer list.\n\nA first bed needs: soil that drains, compost to feed it, and a plan for water. It does not need a tiller, a soil "system," or six kinds of fertilizer.\n\nTest drainage with a hole and a bucket of water before you amend anything. Most "bad soil" is fine soil in a wet spot — and the fix is location, not products. When you do buy, buy compost by the bag with the ingredients printed on it, and seed with the germination rate on the packet. Ours is printed; hold every seed seller to that.',
      tags: ['guides', 'beginners'],
      publishedAt: new Date(Date.now() - 86400000 * 6).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Sharpening Is a Gardening Skill',
      slug: 'sharpening-is-a-skill',
      canonicalPath: '/articles/sharpening-is-a-skill',
      summary: 'A dull pruner tears stems and tires hands. Ten minutes at the bench fixes both.',
      body: 'A pruner should slice a sheet of paper. If yours crushes stems instead of cutting them, the plant pays for it — torn cuts heal slowly and invite disease — and so do your hands by the second hour.\n\nSharpening is a ten-minute skill: clean the blade, find the bevel, work the stone along the bevel only, and test on paper. Our bench does it free for tools we sold, but the honest goal of this guide is that you stop needing us for it.\n\nBring any tool by the counter on a Saturday and we will show you on your own pruners, once, slowly. After that it is muscle memory.',
      tags: ['guides', 'tools'],
      publishedAt: new Date(Date.now() - 86400000 * 17).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'What "Germination Tested" Should Mean',
      slug: 'germination-tested',
      canonicalPath: '/articles/germination-tested',
      summary:
        'The phrase is on every packet. Here is the test behind ours, and the questions to ask any seller.',
      body: '"Germination tested" appears on seed packets the way "natural" appears on snacks: often, and with feeling. A real test has a method — a counted sample, a standard medium, a date — and a result the seller will show you.\n\nOurs: one hundred seeds per lot, on moist paper at the temperature the variety wants, counted at the variety\u2019s standard day. The percentage goes on the packet with the lot number, and lots that fall below standard are composted, not discounted.\n\nAsk any seed seller three questions: how many seeds in the test, when was it run, and what happens to failing lots. The answers tell you whether you are buying seed or buying hope in a paper envelope.',
      tags: ['guides', 'seed'],
      publishedAt: new Date(Date.now() - 86400000 * 30).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Fern & Field Product Story Template',
      path: '__template__/product-story',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-product-media',
          'publisher.hero-media',
          shell({
            title: 'Product name',
            body: 'What it is, what it is made of, and how it did in the demonstration beds.',
            media: lnk('/starter-assets/fernfield-tools.svg', 'Hand tools'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-product-body',
          'publisher.rich-content',
          shell({
            title: 'Field notes',
            body: 'How it performed, what it replaced, and who should buy something else instead.',
          }),
        ),
      ],
    },
    {
      name: 'Fern & Field Guide Template',
      path: '__template__/growing-guide',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-guide-hero',
          'publisher.hero',
          shell({
            title: 'Guide title',
            body: 'The job, the season, and the honest difficulty — up front.',
            media: lnk('/starter-assets/fernfield-hero.svg', 'A large green leaf'),
          }),
        ),
        blk(
          'tpl-guide-steps',
          'publisher.steps',
          shell({
            title: 'The method',
            step1Title: 'Prepare',
            step1Text: 'What to set up before the first seed or cut.',
            step2Title: 'Do',
            step2Text: 'The work itself, in order.',
            step3Title: 'Check',
            step3Text: 'How to tell it worked — and what to do if it did not.',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Featured Product',
      path: '__pattern__/featured-product',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-featured-product',
          'publisher.product-showcase',
          shell({
            title: 'From the bench: this season\u2019s pick',
            body: 'The bypass pruner our bench reaches for, tested in the demonstration beds.',
            link: lnk('/store/bypass-pruner', 'See the pruner'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Seasonal Guide Band',
      path: '__pattern__/seasonal-guide-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-guide-band',
          'publisher.hero-media',
          shell({
            title: 'This season\u2019s guide',
            body: 'Start with the soil: what a first bed actually needs, and what it does not.',
            media: lnk('/starter-assets/fernfield-crates.svg', 'Wooden crates'),
            link: lnk('/articles/start-with-the-soil', 'Read the guide'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Bench Promise',
      path: '__pattern__/bench-promise',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-bench',
          'publisher.feature-grid',
          shell({
            title: 'The bench promise',
            feature1Title: 'Free sharpening',
            feature1Text: 'Every tool we sell, sharpened free for its working life.',
            feature1Icon: 'check',
            feature2Title: 'Tested in our beds',
            feature2Text: 'If it fails the demonstration beds, it leaves the shelf.',
            feature2Icon: 'leaf',
            feature3Title: 'Germination on the packet',
            feature3Text: 'Every seed lot tested, the rate printed where you can read it.',
            feature3Icon: 'shield',
            width: 'standard',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'fernfield',
    brand: 'Fern & Field Supply',
    tagline: 'Tools and seed for growers.',
    announcement: {
      message: 'Spring seed is in — every lot germination-tested, rates on the packet.',
      ctaLabel: 'Shop the catalog',
      href: '/store',
    },
    nav: [
      { label: 'Shop', href: '/store' },
      { label: 'Guides', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Cart', href: '/cart' },
    ],
    cta: {
      title: 'Not sure what you need?',
      body: 'The guides are written by the counter staff. Start with the soil.',
      href: '/articles',
      label: 'Read the guides',
    },
    footerColumns: [
      {
        title: 'Shop',
        items: [
          { label: 'Catalog', href: '/store' },
          { label: 'Cart', href: '/cart' },
          { label: 'Checkout', href: '/checkout' },
        ],
      },
      {
        title: 'The store',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Guides', href: '/articles' },
          { label: 'Shipping & returns', href: '/disclosure' },
        ],
      },
    ],
    legalText: '© Fern & Field Supply. Germination rates printed on every packet.',
  }),
  layouts: [
    {
      name: 'Fern & Field Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Tools, seed, and supplies for people who grow things.',
            body: 'Fern & Field tests what it sells in the demonstration beds behind the store. Seed is germination-tested by lot, tools are sharpened free for life, and the guides are written by the people at the counter.',
            link: lnk('/store', 'Shop the catalog'),
            media: lnk('/starter-assets/fernfield-hero.svg', 'A large green leaf'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-featured',
          'publisher.product-showcase',
          shell({
            title: 'From the bench: this season\u2019s pick',
            body: 'The bypass pruner our bench reaches for first — balanced, repairable, and sharpened free forever.',
            link: lnk('/store/bypass-pruner', 'See the pruner'),
            variant: 'split',
          }),
        ),
        blk(
          'home-guides',
          'publisher.query-list',
          shell({
            title: 'From the guides',
            body: 'Written at the counter, tested in the beds.',
            query: { collection: 'content', limit: 3, sort: 'newest' },
            background: 'surface',
          }),
        ),
        blk(
          'home-promise',
          'publisher.feature-grid',
          shell({
            title: 'The bench promise',
            feature1Title: 'Free sharpening',
            feature1Text: 'Every tool we sell, for its working life.',
            feature1Icon: 'check',
            feature2Title: 'Tested in our beds',
            feature2Text: 'Failures leave the shelf, and the page says why.',
            feature2Icon: 'leaf',
            feature3Title: 'Honest seed',
            feature3Text: 'Germination rate and lot on every packet.',
            feature3Icon: 'shield',
          }),
        ),
      ],
    },
    {
      name: 'Fern & Field Storefront',
      path: '/store',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'store-hero',
          'publisher.hero',
          shell({
            title: 'The catalog',
            body: 'Tools, seed, soil, and supplies. Every product page tells you what it is made of and how it did in our beds — including when the answer is "buy the cheaper one."',
            media: lnk('/starter-assets/fernfield-crates.svg', 'Wooden crates'),
          }),
        ),
        blk(
          'store-featured',
          'publisher.product-showcase',
          shell({
            title: 'Start with the pruner',
            body: 'The single tool that changes a beginner\u2019s season.',
            link: lnk('/store/bypass-pruner', 'See the pruner'),
          }),
        ),
        blk(
          'store-guides-link',
          'publisher.cta',
          shell({
            title: 'Buying for a first bed?',
            body: 'Read the soil guide before the cart. It will make the cart smaller and the season better.',
            link: lnk('/articles/start-with-the-soil', 'Read the guide'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Fern & Field Guides',
      path: '/guides',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'guides-hero',
          'publisher.hero',
          shell({
            title: 'Growing guides',
            body: 'Written at the counter, tested in the demonstration beds behind the store. Start with the soil; sharpen something along the way.',
            media: lnk('/starter-assets/fernfield-hero.svg', 'A large green leaf'),
          }),
        ),
        blk(
          'guides-list',
          'publisher.query-list',
          shell({
            title: 'All guides',
            body: 'Seasonal, practical, and free of product placement — the guides recommend technique before tools.',
            query: { collection: 'content', limit: 10, sort: 'newest' },
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'Fern & Field Supply',
      voice:
        'That page is not in the catalog — it may have gone out of season. Head back to the homepage, or browse the store; everything we sell is listed there.',
    }),
  ],
  products: [
    {
      name: 'Bench-Tested Bypass Pruner',
      slug: 'bypass-pruner',
      canonicalPath: '/store/bypass-pruner',
      summary: 'The pruner our bench reaches for: balanced, repairable, sharpened free for life.',
      description:
        'Forged steel bypass pruner with a replaceable blade and a grip sized for real hands. It spent a full season in the demonstration beds before it earned the shelf.\n\nEvery pruner we sell is sharpened and adjusted free at the bench for its working life, and the blade is a stocked spare part — a tool you can repair beats a tool you replace.',
      kind: 'physical',
      priceMinor: '3400',
      currency: 'USD',
      sku: 'FF-TOOL-001',
      weightGrams: 240,
      mediaAssetId: 'media-fernfield-tools',
      inventoryQuantity: 24,
    },
    {
      name: 'Heirloom Tomato Seed — Lot Tested',
      slug: 'heirloom-tomato-seed',
      canonicalPath: '/store/heirloom-tomato-seed',
      summary:
        'Open-pollinated tomato seed, germination-tested by lot with the rate on the packet.',
      description:
        'Twenty-five seeds per packet from this year\u2019s lot, tested at one hundred seeds on moist paper; the packet carries the lot number and the tested germination rate.\n\nSow indoors six to eight weeks before last frost. If the packet germinates materially below its printed rate when sown as directed, we replace or refund it — your choice.',
      kind: 'physical',
      priceMinor: '450',
      currency: 'USD',
      sku: 'FF-SEED-014',
      weightGrams: 12,
      mediaAssetId: 'media-fernfield-mark',
      inventoryQuantity: 120,
    },
    {
      name: 'Cedar Raised Bed Kit — 4×8',
      slug: 'cedar-raised-bed-kit',
      canonicalPath: '/store/cedar-raised-bed-kit',
      summary:
        'Untreated cedar boards, pre-drilled, with stainless hardware. Assembles in under an hour.',
      description:
        'Four-by-eight raised bed in untreated cedar — no chemical treatment, nothing leaching into food soil. Boards are pre-drilled; hardware is stainless; a square and a driver are the whole tool list.\n\nCedar grays with weather and outlasts pine by years. Fill guidance is in the soil guide on this site; the counter will happily do the cubic-foot math with you.',
      kind: 'physical',
      priceMinor: '18900',
      currency: 'USD',
      sku: 'FF-BED-008',
      weightGrams: 18000,
      mediaAssetId: 'media-fernfield-crates',
      inventoryQuantity: 8,
    },
    {
      name: 'Canvas Tool Roll — Bench Made',
      slug: 'canvas-tool-roll',
      canonicalPath: '/store/canvas-tool-roll',
      summary: 'Waxed canvas roll with eight pockets, made for the bench by a local saddler.',
      description:
        'Eight pockets sized for pruners, trowels, snips, and the knife every gardener swears they do not carry. Waxed canvas shrugs off wet beds and wipes clean.\n\nMade in small batches by a saddler two towns over; when a batch sells out, the page says so until the next one lands.',
      kind: 'physical',
      priceMinor: '5200',
      currency: 'USD',
      sku: 'FF-TOOL-022',
      weightGrams: 420,
      mediaAssetId: 'media-fernfield-hero',
      inventoryQuantity: 15,
    },
  ],
}
