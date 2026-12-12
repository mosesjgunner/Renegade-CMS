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
 * Agency & consulting flagship kit — Northlight Studio.
 *
 * Journey (draft §6.3): portfolio -> case study -> consultation
 * request. The consultation form is a real installed form; case
 * studies are written as the studio's own project record, with no
 * borrowed client names and no invented metrics.
 */

const consultForm: StarterFormDef = {
  ref: 'consultation',
  name: 'Consultation Request',
  title: 'Book a consultation',
  template: 'contact',
  publicPath: '/forms/consultation',
  consentText:
    'Northlight Studio uses these details only to prepare for and hold your consultation. We do not sell or share them.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Work email' },
    {
      key: 'company',
      type: 'text',
      required: true,
      label: 'Company or organization',
    },
    {
      key: 'project',
      type: 'textarea',
      required: true,
      label: 'What are you trying to ship?',
      helpText: 'The product, the audience, and the deadline you are working against.',
    },
    {
      key: 'budget',
      type: 'text',
      label: 'Budget range (optional)',
      helpText: 'A range is enough. It changes the shape of the proposal, not the honesty of it.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New consultation request — reply within one business day' },
  ],
}

export const agencyConsultingStarter: StarterDefinition = {
  id: 'agency-consulting',
  name: 'Northlight Studio',
  archetype: 'agency',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A design and engineering studio site: work index, full case studies, a published process, and a consultation form that starts real engagements.',
  description:
    'Agency flagship kit. A prospect reads the work, studies a case end to end, and books a consultation through a real installed form. Stark black-and-blue art direction with zero-radius geometry — the opposite of the warm kits on purpose.',
  features: [
    'Work index and case-study page family',
    'Consultation form installed with the starter (contact + task intake)',
    'Published engagement process and pricing posture',
    'Studio notes articles on design and delivery',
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
      { label: 'Work', href: '/work' },
      { label: 'Process', href: '/process' },
      { label: 'Studio Notes', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Start a Project', href: '/contact' },
    ],
    footer: [
      { label: 'Work', href: '/work' },
      { label: 'Process', href: '/process' },
      { label: 'Engagement Terms', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Northlight Studio',
    siteDescription: 'A design and engineering studio for products that have to work.',
    footerText: 'Northlight Studio. Small team, senior people, written proposals.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f7f7f5',
      'color.surface': '#ffffff',
      'color.ink': '#101014',
      'color.accent': '#1d4ed8',
      'color.focus': '#1d4ed8',
      'color.muted': '#5c5c66',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
      'spacing.relaxed': '4rem',
      'radii.normal': '0px',
      'widths.content': '80rem',
      'shadows.card': 'none',
      'motion.duration': '0ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-northlight-hero',
      title: 'Northlight diagonal composition',
      filename: 'northlight-hero.svg',
      altText: 'Bold blue and black diagonal planes crossing a pale field.',
      description: 'Original diagonal composition for the Northlight homepage hero.',
    }),
    mediaDef({
      id: 'media-northlight-process',
      title: 'Northlight process steps artwork',
      filename: 'northlight-process.svg',
      altText: 'Four rising blocks suggesting stages of an engagement.',
      description: 'Process-page artwork in the Northlight geometry.',
    }),
    mediaDef({
      id: 'media-northlight-grid',
      title: 'Northlight work grid mark',
      filename: 'northlight-grid.svg',
      kind: 'graphic',
      altText: 'A grid of squares with blue accents.',
      description: 'Northlight grid mark used on case studies.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-northlight-case',
      title: 'Northlight case study frame',
      filename: 'northlight-case.svg',
      altText: 'A browser-like frame holding a case study layout.',
      description: 'Case-study artwork for the work pages.',
    }),
  ],
  members: [
    {
      email: 'ines@northlight.example',
      displayName: 'Ines Halvorsen',
      handle: 'ines-halvorsen',
      bio: 'Design director. Fifteen years of product design; still sketches the first screen on paper.',
      roleTitle: 'Design Director',
    },
    {
      email: 'marcus@northlight.example',
      displayName: 'Marcus Oyelaran',
      handle: 'marcus-oyelaran',
      bio: 'Engineering lead. Builds the boring, reliable middle of products so the interesting edges can shine.',
      roleTitle: 'Engineering Lead',
    },
  ],
  pages: [
    {
      title: 'About Northlight Studio',
      slug: 'about',
      canonicalPath: '/about',
      summary:
        'A small senior studio: no hand-offs, no account managers, no juniors learning on your budget.',
      body: '## The studio\n\nNorthlight is a small studio on purpose. The people in the first meeting are the people who do the work; there is no hand-off to a team you have never met, and no account manager translating in between.\n\nWe take on a handful of engagements a year, mostly product design and front-end engineering for teams whose product has outgrown its first version.\n\n### What we are not\n\nNot a staffing agency, not a white-label shop, and not interested in growth-at-all-costs work. If we are not the right studio, we will say so in the first call and point at who is.',
      status: 'published',
    },
    {
      title: 'Engagement Terms & Disclosure',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'How engagements are priced, what we will not do, and who owns the work.',
      body: '## Engagement terms\n\n### Pricing posture\n\nEngagements are fixed-fee against a written scope, or weekly against a written cap. We do not bill open-ended hours, and we do not take equity or revenue share in place of fees.\n\n### Ownership\n\nThe client owns the work product outright on final payment — design files, source code, and documentation. We retain the right to describe the engagement in our portfolio unless the agreement says otherwise.\n\n### What we will not do\n\nDark patterns, deceptive pricing flows, and engagement-maximizing mechanics aimed at children. Declining that work is a term of doing business with us, not a negotiation.\n\nThis page is the starter copy the site shipped with; the studio replaces it with its executed terms before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Northlight Studio',
      contactEmail: 'studio@northlight.example',
      note: 'Consultation requests are kept with the engagement file when a project proceeds, and deleted on request when it does not.',
    }),
  ],
  articles: [
    {
      title: 'The Redesign Brief Is Usually a Diagnosis Problem',
      slug: 'redesign-brief-diagnosis',
      canonicalPath: '/articles/redesign-brief-diagnosis',
      summary:
        'Most redesign briefs describe a symptom. The first two weeks of our process find the disease.',
      body: 'Almost every redesign brief we receive says the same thing in different words: the site looks dated. Sometimes that is even true. More often the dated look is the visible symptom of a structural problem — a navigation that mirrors the org chart, a checkout that leaks at one specific step, content nobody owns.\n\nRedesigning the symptom produces a prettier version of the same problem, on a deadline, at full price.\n\nOur first two weeks are diagnosis: analytics read honestly, support tickets read at all, and five customer calls. Twice this year the diagnosis changed the engagement entirely — once into a navigation repair at a tenth of the redesign budget. The client kept the change. So did we: it bought the relationship every future brief will run through.',
      tags: ['process', 'design'],
      publishedAt: new Date(Date.now() - 86400000 * 7).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Fixed-Fee Means We Carry the Estimation Risk',
      slug: 'fixed-fee-risk',
      canonicalPath: '/articles/fixed-fee-risk',
      summary: 'Why the studio prices fixed-fee, and what it demands from both sides to work.',
      body: 'Hourly billing puts the estimation risk on the client, which is backwards: the studio has seen fifty of these projects and the client has seen one. Fixed-fee pricing moves the risk to the party with the information.\n\nIt only works with discipline on both sides. From us: a written scope that names what is excluded, in plain language, before signature. From the client: one decision-maker who can actually decide, and feedback inside the windows the schedule assumes.\n\nWhen scope genuinely changes mid-flight — it happens, markets move — we price the change in writing before doing it. Nobody learns what something cost from an invoice.',
      tags: ['engagements', 'pricing'],
      publishedAt: new Date(Date.now() - 86400000 * 21).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Case Notes: Rebuilding a Booking Flow Without Losing the Regulars',
      slug: 'booking-flow-case-notes',
      canonicalPath: '/articles/booking-flow-case-notes',
      summary:
        'A regional services client, a five-step booking flow cut to two, and the regulars kept whole.',
      body: 'The client — a regional services business we describe rather than name, per their preference — had a booking flow built by accretion: five steps, two account systems, and a phone number doing the work the software should have done.\n\n### What we found\n\nThe diagnosis pass showed regulars completing bookings by phone because step three demanded information the business already had. The flow was not ugly; it was amnesiac.\n\n### What we shipped\n\nTwo steps. Returning customers recognized and pre-filled, guests checked out without an account, and the phone number kept — for humans, not as a workaround. The studio\u2019s rule held: measure the fix by whether the regulars stop calling, not by whether the screenshots look modern.',
      tags: ['case-notes', 'engineering'],
      publishedAt: new Date(Date.now() - 86400000 * 40).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Northlight Case Study Template',
      path: '__template__/case-study',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-case-hero',
          'publisher.hero',
          shell({
            title: 'Case study title',
            body: 'The client described honestly, the problem in one sentence, the outcome in one sentence.',
            media: lnk('/starter-assets/northlight-case.svg', 'Case study frame artwork'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-case-diagnosis',
          'publisher.rich-content',
          shell({
            title: 'Diagnosis',
            body: 'What the evidence showed before anything was designed.',
          }),
        ),
        blk(
          'tpl-case-work',
          'publisher.rich-content',
          shell({
            title: 'The work',
            body: 'What shipped, what was deliberately not built, and what it cost in writing.',
          }),
        ),
      ],
    },
    {
      name: 'Northlight Studio Note Template',
      path: '__template__/studio-note',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-note-hero',
          'publisher.hero',
          shell({ title: 'Note title', body: 'The claim, up front, in one paragraph.' }),
        ),
        blk(
          'tpl-note-body',
          'publisher.rich-content',
          shell({ title: 'The argument', body: 'Evidence first, opinion labeled as opinion.' }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Case Study Index Row',
      path: '__pattern__/case-study-row',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-case-row',
          'publisher.hero-media',
          shell({
            title: 'Booking flow, rebuilt',
            body: 'Five steps cut to two; the regulars stopped booking by phone.',
            media: lnk('/starter-assets/northlight-case.svg', 'Case study frame artwork'),
            link: lnk('/articles/booking-flow-case-notes', 'Read the case notes'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Process Strip',
      path: '__pattern__/process-strip',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-process-steps',
          'publisher.steps',
          shell({
            title: 'How an engagement runs',
            step1Title: 'Diagnosis',
            step1Text: 'Two weeks of evidence before anything is designed.',
            step2Title: 'Written scope',
            step2Text: 'Fixed fee, exclusions named in plain language.',
            step3Title: 'Build',
            step3Text: 'Weekly demos against the real product, not decks.',
            step4Title: 'Handover',
            step4Text: 'Files, code, and documentation the client owns outright.',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Consultation Band',
      path: '__pattern__/consultation-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-consult-note',
          'publisher.rich-content',
          shell({
            title: 'Start with a conversation',
            body: 'Thirty minutes, the senior people, no pitch deck. If we are not the right studio we will say so and point at who is.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('pat-consult-form', consultForm, { width: 'standard' }),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'northlight',
    brand: 'Northlight Studio',
    tagline: 'Design and engineering studio.',
    announcement: {
      message: 'Now booking one engagement for next quarter.',
      ctaLabel: 'Book a consultation',
      href: '/contact',
    },
    nav: [
      { label: 'Work', href: '/work' },
      { label: 'Process', href: '/process' },
      { label: 'Studio Notes', href: '/articles' },
      { label: 'About', href: '/about' },
    ],
    cta: {
      title: 'Have something to ship?',
      body: 'Start with a thirty-minute consultation.',
      href: '/contact',
      label: 'Book a consultation',
    },
    footerColumns: [
      {
        title: 'Studio',
        items: [
          { label: 'Work', href: '/work' },
          { label: 'Process', href: '/process' },
          { label: 'About', href: '/about' },
        ],
      },
      {
        title: 'Engage',
        items: [
          { label: 'Book a consultation', href: '/contact' },
          { label: 'Engagement terms', href: '/disclosure' },
          { label: 'Studio notes', href: '/articles' },
        ],
      },
    ],
    legalText: '© Northlight Studio. Client work belongs to the clients.',
  }),
  layouts: [
    {
      name: 'Northlight Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Products that have to work, designed like it.',
            body: 'Northlight is a small senior studio for product design and front-end engineering. The people in the first meeting do the work. Proposals are written, fees are fixed, and the client owns everything at the end.',
            link: lnk('/work', 'See the work'),
            media: lnk('/starter-assets/northlight-hero.svg', 'Diagonal composition'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-work',
          'publisher.hero-media',
          shell({
            title: 'Recent case notes',
            body: 'A booking flow rebuilt around its regulars — five steps cut to two, and the phone workarounds retired.',
            media: lnk('/starter-assets/northlight-case.svg', 'Case study frame artwork'),
            link: lnk('/articles/booking-flow-case-notes', 'Read the case notes'),
            variant: 'split',
          }),
        ),
        blk(
          'home-process',
          'publisher.steps',
          shell({
            title: 'How an engagement runs',
            step1Title: 'Diagnosis',
            step1Text: 'Two weeks of evidence before anything is designed.',
            step2Title: 'Written scope',
            step2Text: 'Fixed fee, exclusions named in plain language.',
            step3Title: 'Build',
            step3Text: 'Weekly demos against the real product, not decks.',
            step4Title: 'Handover',
            step4Text: 'Files, code, and documentation the client owns outright.',
            background: 'surface',
          }),
        ),
        blk(
          'home-principles',
          'publisher.feature-grid',
          shell({
            title: 'Working principles',
            feature1Title: 'Senior people only',
            feature1Text: 'No hand-offs, no juniors learning on your budget.',
            feature1Icon: 'users',
            feature2Title: 'Written everything',
            feature2Text: 'Scope, fees, and changes — in writing before work, never after.',
            feature2Icon: 'check',
            feature3Title: 'We decline work',
            feature3Text: 'Dark patterns and deceptive flows are a hard no, stated up front.',
            feature3Icon: 'shield',
          }),
        ),
      ],
    },
    {
      name: 'Northlight Work',
      path: '/work',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'work-hero',
          'publisher.hero',
          shell({
            title: 'Work',
            body: 'A short index, kept honest: engagements we can describe, written the way we would describe them to the client\u2019s face.',
          }),
        ),
        blk(
          'work-case-1',
          'publisher.hero-media',
          shell({
            title: 'Booking flow, rebuilt',
            body: 'Regional services client. Five steps cut to two; regulars recognized instead of re-interrogated.',
            media: lnk('/starter-assets/northlight-case.svg', 'Case study frame artwork'),
            link: lnk('/articles/booking-flow-case-notes', 'Read the case notes'),
            variant: 'split',
          }),
        ),
        blk(
          'work-note',
          'publisher.rich-content',
          shell({
            title: 'On names',
            body: 'Some clients prefer to be described rather than named, and some engagements are under agreement not to publish yet. The case notes say which is which; nothing here is padded with borrowed logos.',
          }),
        ),
      ],
    },
    {
      name: 'Northlight Process',
      path: '/process',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'process-hero',
          'publisher.hero',
          shell({
            title: 'Process',
            body: 'Four stages, no theater. The process exists to move risk from the client\u2019s budget to our expertise, where it belongs.',
            media: lnk('/starter-assets/northlight-process.svg', 'Process steps artwork'),
          }),
        ),
        blk(
          'process-steps',
          'publisher.steps',
          shell({
            title: 'The stages',
            step1Title: 'Diagnosis (weeks 1–2)',
            step1Text:
              'Analytics, support tickets, customer calls. Sometimes the answer is a repair, not a redesign — and we say so.',
            step2Title: 'Written scope',
            step2Text: 'Fixed fee against a scope that names its exclusions in plain language.',
            step3Title: 'Build',
            step3Text:
              'Weekly demos on the real product. Changes priced in writing before they are built.',
            step4Title: 'Handover',
            step4Text: 'Design files, source, and documentation — owned by the client outright.',
          }),
        ),
        blk(
          'process-cta',
          'publisher.cta',
          shell({
            title: 'Start at diagnosis',
            body: 'Every engagement starts with the evidence. Book the consultation.',
            link: lnk('/contact', 'Book a consultation'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Northlight Contact',
      path: '/contact',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'contact-hero',
          'publisher.hero',
          shell({
            title: 'Book a consultation',
            body: 'Thirty minutes with the senior people. Tell us what you are trying to ship; we will tell you honestly whether we are the studio for it.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('contact-form', consultForm, { width: 'standard' }),
        blk(
          'contact-direct',
          'publisher.contact-info',
          shell({
            title: 'Prefer email?',
            email: 'studio@northlight.example',
            body: 'One inbox, read by the partners.',
            width: 'standard',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'Northlight Studio',
      voice:
        'That page is out of scope — it does not exist on this site. Head back to the homepage, or look at the work; everything we publish is indexed there.',
    }),
  ],
  forms: [consultForm],
}
