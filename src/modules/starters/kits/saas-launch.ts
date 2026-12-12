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
 * SaaS launch flagship kit — Ledgerline.
 *
 * Journey (draft §6.12): features -> pricing -> waitlist signup.
 * A launch site that practices what a trustworthy SaaS preaches:
 * pricing published before the product opens, a waitlist form
 * that says exactly what joining means, and a data-handling
 * disclosure written before there is data to handle.
 */

const waitlistForm: StarterFormDef = {
  ref: 'waitlist',
  name: 'Waitlist Signup',
  title: 'Join the waitlist',
  template: 'waitlist',
  publicPath: '/forms/waitlist',
  consentText:
    'Ledgerline uses your email only for launch updates — a handful of messages, listed on this page. No selling, no sharing, no surprise newsletters.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    {
      key: 'business',
      type: 'text',
      label: 'Business or practice (optional)',
      helpText: 'Helps us invite the right mix of early users.',
    },
    {
      key: 'bookkeeping',
      type: 'textarea',
      label: 'What does your bookkeeping look like today? (optional)',
      helpText:
        'Spreadsheet, shoebox, software, or an accountant who deserves a medal. One line is plenty.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New waitlist signup — send the confirmation note' },
  ],
}

export const saasLaunchStarter: StarterDefinition = {
  id: 'saas-launch',
  name: 'Ledgerline',
  archetype: 'saas',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A SaaS launch site: features, published pricing, a changelog, and a waitlist that tells you exactly what joining means.',
  description:
    'SaaS launch flagship kit. A prospect reads the features, checks the pricing — published before launch, grandfathered for waitlist members — and joins the waitlist through a real installed form. Clean ledger-line art direction in slate and sky.',
  features: [
    'Feature and pricing page family (pricing published pre-launch)',
    'Waitlist form installed with the starter (contact + task intake)',
    'Data-handling disclosure written before launch',
    'Changelog articles as the product record',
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
      { label: 'Features', href: '/features' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'Changelog', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Join the Waitlist', href: '/waitlist' },
    ],
    footer: [
      { label: 'Pricing', href: '/pricing' },
      { label: 'Data Handling', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Ledgerline',
    siteDescription: 'Bookkeeping that small businesses can read at a glance.',
    footerText:
      'Ledgerline. Your books are your data; export everything, any time, in open formats.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f8fafc',
      'color.surface': '#ffffff',
      'color.ink': '#0f172a',
      'color.accent': '#0369a1',
      'color.focus': '#0369a1',
      'color.muted': '#5b6b82',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '0.75rem',
      'widths.content': '76rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '100ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-ledgerline-hero',
      title: 'Ledgerline ledger lines',
      filename: 'ledgerline-hero.svg',
      altText: 'Ledger rows resolving into a large check mark.',
      description: 'Original ledger-line artwork for the Ledgerline homepage hero.',
    }),
    mediaDef({
      id: 'media-ledgerline-chart',
      title: 'Ledgerline cash-flow line',
      filename: 'ledgerline-chart.svg',
      altText: 'A rising line chart with two marked points.',
      description: 'Chart artwork for the features pages.',
    }),
    mediaDef({
      id: 'media-ledgerline-mark',
      title: 'Ledgerline mark',
      filename: 'ledgerline-mark.svg',
      kind: 'graphic',
      altText: 'A dark ledger card with lines and a sky-blue check.',
      description: 'Ledgerline mark used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-ledgerline-plans',
      title: 'Ledgerline plan cards',
      filename: 'ledgerline-plans.svg',
      altText: 'Three plan cards in a row, the middle one emphasized.',
      description: 'Plan-card artwork for the pricing page.',
    }),
  ],
  members: [
    {
      email: 'ruth@ledgerline.example',
      displayName: 'Ruth Callahan',
      handle: 'ruth-callahan',
      bio: 'Founder. Bookkeeper for twenty years before she started building the software she wanted.',
      roleTitle: 'Founder',
    },
    {
      email: 'dev@ledgerline.example',
      displayName: 'Devon Park',
      handle: 'devon-park',
      bio: 'Engineer. Owns the import pipelines and the sacred rule: never mutate a posted entry.',
      roleTitle: 'Engineer',
    },
  ],
  pages: [
    {
      title: 'About Ledgerline',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'Built by a bookkeeper who got tired of apologizing for the software.',
      body: '## Why this exists\n\nLedgerline is built by a bookkeeper. Twenty years of closing other people\u2019s books in software designed for accountants produced a short list of grievances: ledgers owners cannot read, exports that are really hostage notes, and "simple" tools that hide the double-entry until something breaks.\n\nSo we are building the opposite: a real double-entry ledger, presented so a business owner can read it at a glance, with export of everything — every entry, every attachment — in open formats, any time, whether the account is paid or not.\n\n### The launch\n\nLedgerline opens in cohorts from the waitlist, so support stays human while the product hardens. Pricing is published now and grandfathered for waitlist members at the launch rate.',
      status: 'published',
    },
    {
      title: 'Data Handling & Security Disclosure',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'Where your books live, who can see them, and how you take them with you.',
      body: '## Data handling\n\n### Your books are your data\n\nEvery account can export its complete ledger — entries, attachments, and audit history — in open formats at any time, including after cancellation. Export is a feature of the data model, not a support favor.\n\n### Who can see what\n\nYour books are visible to your account\u2019s members, with the roles you set. Ledgerline staff do not browse customer books; support access is granted by you, time-boxed, and logged in your audit history where you can read it.\n\n### The ledger rule\n\nPosted entries are never mutated. Corrections are reversing entries, visible in the audit history forever. It is how real ledgers have worked for centuries, and it is why an auditor will trust yours.\n\n### Before launch\n\nThis disclosure is published before the product opens, deliberately: the promises are easier to keep when they were never secret. Independent security review is scheduled before the first paid cohort and its summary will be published here.\n\nThis page is the starter copy the site shipped with; the company replaces it with its executed policies before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Ledgerline',
      contactEmail: 'hello@ledgerline.example',
      note: 'Waitlist emails are used only for the launch messages described on the waitlist page. Joining the waitlist creates no account and no obligation, and leaving is one click in any message.',
    }),
  ],
  articles: [
    {
      title: 'Changelog: Import That Admits What It Could Not Read',
      slug: 'changelog-import-honesty',
      canonicalPath: '/articles/changelog-import-honesty',
      summary:
        'The CSV importer now files a per-row report instead of silently dropping what it cannot parse.',
      body: 'Every bookkeeper has lived this: an import "succeeds," and three weeks later a missing row surfaces during reconciliation. Silent partial imports are how ledgers learn to lie.\n\nLedgerline\u2019s importer now ends every run with a per-row report: what landed, what was transformed, and what was refused — with the reason, in the row\u2019s own line. Refused rows go to a review queue, never to the void.\n\nIt is less magical than "AI-powered import." It is also how trust is built with the people who will stake a tax filing on your numbers.',
      tags: ['changelog', 'engineering'],
      publishedAt: new Date(Date.now() - 86400000 * 3).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Why Posted Entries Never Change',
      slug: 'posted-entries-never-change',
      canonicalPath: '/articles/posted-entries-never-change',
      summary:
        'The oldest rule in bookkeeping is the feature: corrections are new entries, not edits.',
      body: 'In Ledgerline, a posted entry is immutable. Made a mistake? The correction is a reversing entry, linked to the original, with a note. Both stay visible, forever, in the audit history.\n\nThis is not nostalgia — it is how double-entry has maintained trust for five centuries, and it is the first thing modern tools quietly dropped in the name of simplicity. An editable ledger is a spreadsheet with better marketing.\n\nOwners feel the difference at the exact moment it matters: the question "who changed this number?" always has an answer, and the answer is never "the software."',
      tags: ['product', 'bookkeeping'],
      publishedAt: new Date(Date.now() - 86400000 * 12).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Pricing, Published Before Launch (and Grandfathered)',
      slug: 'pricing-before-launch',
      canonicalPath: '/articles/pricing-before-launch',
      summary:
        'The prices are on the site today. Waitlist members keep the launch rate for two years.',
      body: 'Most launch sites hide pricing until the product opens, then discover what the market will bear — on the market. We are publishing ours now, on the pricing page, in whole dollars.\n\nTwo commitments come with it. First: waitlist members who join before launch keep the launch rate for their first two years, in writing, whatever the list price does. Second: prices change at most once a year, announced ninety days ahead, and never retroactively.\n\nSoftware pricing is a trust surface. A company cagey about prices before it has your data will not become transparent after.',
      tags: ['pricing', 'launch'],
      publishedAt: new Date(Date.now() - 86400000 * 20).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Ledgerline Feature Page Template',
      path: '__template__/feature-page',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-feature-hero',
          'publisher.hero',
          shell({
            title: 'Feature name',
            body: 'What it does, who it saves time for, and what it deliberately does not do.',
            media: lnk('/starter-assets/ledgerline-chart.svg', 'Cash-flow line'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-feature-body',
          'publisher.rich-content',
          shell({
            title: 'How it works',
            body: 'Specifics: the rule it follows, the edge cases it admits, the export it produces.',
          }),
        ),
      ],
    },
    {
      name: 'Ledgerline Changelog Template',
      path: '__template__/changelog-entry',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-change-hero',
          'publisher.hero',
          shell({
            title: 'What changed',
            body: 'One paragraph, no adjectives doing load-bearing work.',
          }),
        ),
        blk(
          'tpl-change-body',
          'publisher.rich-content',
          shell({
            title: 'Details',
            body: 'What landed, what was refused, and what is still open — the import-report standard, applied to ourselves.',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Pricing Table (Launch)',
      path: '__pattern__/pricing-launch',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-pricing',
          'publisher.pricing-table',
          shell({
            title: 'Pricing',
            body: 'Whole dollars, published before launch. Waitlist members keep the launch rate for two years.',
            tier1Name: 'Solo',
            tier1Price: '$15',
            tier1Period: '/month',
            tier1Features:
              'One business, one user\nFull double-entry ledger\nBank import with per-row reports\nComplete export, any time',
            tier2Name: 'Team',
            tier2Price: '$35',
            tier2Period: '/month',
            tier2Features:
              'Everything in Solo\nUp to five seats with roles\nAccountant seat included\nPriority support from bookkeepers',
            tier2Featured: true,
            tier2Cta: lnk('/waitlist', 'Join the waitlist'),
            tier3Name: 'Practice',
            tier3Price: '$90',
            tier3Period: '/month',
            tier3Features:
              'Everything in Team\nMultiple client books\nPractice-wide audit view\nQuarterly books review call',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Feature Trio',
      path: '__pattern__/feature-trio',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-trio',
          'publisher.feature-grid',
          shell({
            title: 'Built on bookkeeping rules',
            feature1Title: 'Immutable ledger',
            feature1Text: 'Posted entries never change; corrections are reversing entries.',
            feature1Icon: 'lock',
            feature2Title: 'Honest imports',
            feature2Text: 'Per-row reports. Refused rows go to a queue, never to the void.',
            feature2Icon: 'check',
            feature3Title: 'Total export',
            feature3Text: 'Every entry and attachment, in open formats, paid or not.',
            feature3Icon: 'download',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Waitlist Band',
      path: '__pattern__/waitlist-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-waitlist-note',
          'publisher.callout',
          shell({
            title: 'What joining means',
            body: 'A handful of launch emails — the cohort invitation, the pricing reminder, and the launch note. No newsletter ambush; the product\u2019s changelog lives on this site.',
            tone: 'info',
            width: 'standard',
          }),
        ),
        formBlk('pat-waitlist-form', waitlistForm, { width: 'standard' }),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'ledgerline',
    brand: 'Ledgerline',
    tagline: 'Bookkeeping you can read.',
    announcement: {
      message: 'Ledgerline opens in cohorts — the waitlist is the door.',
      ctaLabel: 'Join the waitlist',
      href: '/waitlist',
    },
    nav: [
      { label: 'Features', href: '/features' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'Changelog', href: '/articles' },
      { label: 'About', href: '/about' },
    ],
    cta: {
      title: 'Books you can read at a glance',
      body: 'Join the waitlist; launch pricing is grandfathered for two years.',
      href: '/waitlist',
      label: 'Join the waitlist',
    },
    footerColumns: [
      {
        title: 'Product',
        items: [
          { label: 'Features', href: '/features' },
          { label: 'Pricing', href: '/pricing' },
          { label: 'Changelog', href: '/articles' },
        ],
      },
      {
        title: 'Company',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Data handling', href: '/disclosure' },
          { label: 'Join the waitlist', href: '/waitlist' },
        ],
      },
    ],
    legalText: '© Ledgerline. Your books are your data.',
  }),
  layouts: [
    {
      name: 'Ledgerline Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Bookkeeping a business owner can actually read.',
            body: 'Ledgerline is a real double-entry ledger presented at a glance: honest imports, an audit history that answers "who changed this?", and export of everything, any time. Opening in cohorts from the waitlist.',
            link: lnk('/waitlist', 'Join the waitlist'),
            media: lnk(
              '/starter-assets/ledgerline-hero.svg',
              'Ledger lines resolving into a check',
            ),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-trio',
          'publisher.feature-grid',
          shell({
            title: 'Built on bookkeeping rules',
            feature1Title: 'Immutable ledger',
            feature1Text: 'Posted entries never change; corrections are reversing entries.',
            feature1Icon: 'lock',
            feature2Title: 'Honest imports',
            feature2Text: 'Per-row reports. Refused rows go to a queue, never to the void.',
            feature2Icon: 'check',
            feature3Title: 'Total export',
            feature3Text: 'Every entry and attachment, in open formats, paid or not.',
            feature3Icon: 'download',
            background: 'surface',
          }),
        ),
        blk(
          'home-changelog',
          'publisher.query-list',
          shell({
            title: 'From the changelog',
            body: 'What is landing while the cohorts form.',
            query: { collection: 'content', limit: 3, sort: 'newest' },
          }),
        ),
        blk(
          'home-pricing-teaser',
          'publisher.cta',
          shell({
            title: 'Pricing is already published',
            body: 'Whole dollars, grandfathered for waitlist members. Read it before you join anything.',
            link: lnk('/pricing', 'See pricing'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Ledgerline Features',
      path: '/features',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'features-hero',
          'publisher.hero',
          shell({
            title: 'Features',
            body: 'A short list, kept honest: what Ledgerline does, and — in the changelog — what it does not do yet.',
            media: lnk('/starter-assets/ledgerline-chart.svg', 'Cash-flow line'),
          }),
        ),
        blk(
          'features-list',
          'publisher.service-list',
          shell({
            title: 'The core',
            service1Name: 'The readable ledger',
            service1Description:
              'Double-entry underneath, plain language on top. Balances that explain themselves.',
            service1Price: 'Every plan',
            service2Name: 'Bank import with reports',
            service2Description:
              'Per-row import reports; refused rows queued with reasons, never dropped silently.',
            service2Price: 'Every plan',
            service3Name: 'Audit history',
            service3Description:
              'Every change, by whom, when — including time-boxed support access you grant.',
            service3Price: 'Every plan',
            service4Name: 'Total export',
            service4Description:
              'Entries, attachments, and audit history in open formats. Leaving is a feature.',
            service4Price: 'Every plan, even cancelled',
          }),
        ),
      ],
    },
    {
      name: 'Ledgerline Pricing',
      path: '/pricing',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pricing-hero',
          'publisher.hero',
          shell({
            title: 'Pricing',
            body: 'Published before launch, in whole dollars. Waitlist members keep the launch rate for two years; prices change at most yearly, announced ninety days ahead, never retroactively.',
            media: lnk('/starter-assets/ledgerline-plans.svg', 'Three plan cards'),
            alignment: 'center',
            width: 'standard',
          }),
        ),
        blk(
          'pricing-table',
          'publisher.pricing-table',
          shell({
            title: 'Plans',
            tier1Name: 'Solo',
            tier1Price: '$15',
            tier1Period: '/month',
            tier1Features:
              'One business, one user\nFull double-entry ledger\nBank import with per-row reports\nComplete export, any time',
            tier2Name: 'Team',
            tier2Price: '$35',
            tier2Period: '/month',
            tier2Features:
              'Everything in Solo\nUp to five seats with roles\nAccountant seat included\nPriority support from bookkeepers',
            tier2Featured: true,
            tier2Cta: lnk('/waitlist', 'Join the waitlist'),
            tier3Name: 'Practice',
            tier3Price: '$90',
            tier3Period: '/month',
            tier3Features:
              'Everything in Team\nMultiple client books\nPractice-wide audit view\nQuarterly books review call',
            width: 'standard',
          }),
        ),
        blk(
          'pricing-faq',
          'publisher.faq',
          shell({
            title: 'Pricing questions',
            question1: 'What does grandfathered mean, exactly?',
            answer1:
              'If you join from the waitlist, your launch rate is locked for twenty-four months from your start date, whatever the list price does.',
            question2: 'Can I export if I cancel?',
            answer2:
              'Yes. Export is available on cancelled accounts too — your books are your data.',
            question3: 'Is there a free plan?',
            answer3:
              'There is a read-only free tier for a single book at launch. The full ledger starts at Solo; we would rather charge honestly than monetize your data.',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Ledgerline Waitlist',
      path: '/waitlist',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'waitlist-hero',
          'publisher.hero',
          shell({
            title: 'Join the waitlist',
            body: 'Cohorts open in order, sized so support stays human. Joining sends a handful of launch emails — nothing else, ever.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('waitlist-form', waitlistForm, { width: 'standard' }),
      ],
    },
    notFoundLayout({
      brand: 'Ledgerline',
      voice:
        'That page does not balance — it is not on this site. Head back to the homepage; the features and pricing are both posted there.',
    }),
  ],
  forms: [waitlistForm],
}
