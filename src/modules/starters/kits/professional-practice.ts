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
 * Professional practice flagship kit — Alder & Vance.
 *
 * Journey (draft §6.8): practice areas -> consultation request ->
 * human follow-up. The intake form deliberately collects NO case
 * details: it asks for contact information and a general topic
 * only, and says why, on the page. Appointment booking is declared
 * as an optional provider through the PX-11 mechanism.
 */

const intakeForm: StarterFormDef = {
  ref: 'consultation-request',
  name: 'Consultation Request',
  title: 'Request a consultation',
  template: 'contact',
  publicPath: '/forms/consultation-request',
  consentText:
    'Alder & Vance uses these details only to respond to your consultation request. Sending this form does not create an attorney-client relationship.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    { key: 'phone', type: 'text', label: 'Phone (optional)' },
    {
      key: 'topic',
      type: 'text',
      required: true,
      label: 'General topic',
      helpText:
        'A few words only — for example "estate planning" or "small business contract". Please do not send case details, documents, or anything confidential through this form.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New consultation request — conflicts check, then respond' },
  ],
}

export const professionalPracticeStarter: StarterDefinition = {
  id: 'professional-practice',
  name: 'Alder & Vance',
  archetype: 'professional-practice',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A law practice site: practice areas, attorney profiles, and a consultation request form that protects confidentiality by design.',
  description:
    'Professional practice flagship kit. A prospective client reads the practice areas, checks the fee posture, and requests a consultation through a form that collects contact details and a general topic — never case facts. Classical pillar-and-serif art direction in navy and oxblood.',
  features: [
    'Practice-area page family with a full area detail page',
    'Consultation request form installed with the starter (contact + task intake)',
    'Confidentiality-first intake: no case details collected on the public site',
    'Fee posture and engagement disclosure published as a page',
    'Optional appointment-booking provider declared via PX-11 requirements',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['forms'],
    optionalModules: [],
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
    optionalProviders: [
      {
        id: 'appointment-booking',
        label: 'Appointment booking',
        nextAction:
          'Connect a booking provider to let prospective clients book a consultation slot directly. Until then, the consultation request form is the intake path.',
      },
    ],
  },
  navigation: {
    primary: [
      { label: 'Practice Areas', href: '/practice-areas' },
      { label: 'Attorneys', href: '/attorneys' },
      { label: 'Insights', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Request a Consultation', href: '/contact' },
    ],
    footer: [
      { label: 'Practice Areas', href: '/practice-areas' },
      { label: 'Fees & Engagement', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Alder & Vance',
    siteDescription: 'Counsel for families and small businesses — plain language, written fees.',
    footerText:
      'Alder & Vance LLP. This site is general information, not legal advice; no attorney-client relationship is formed by reading or writing to us.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f7f5f0',
      'color.surface': '#ffffff',
      'color.ink': '#1c2430',
      'color.accent': '#1e3a5f',
      'color.focus': '#1e3a5f',
      'color.muted': '#5d6572',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'Georgia, serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '0px',
      'widths.content': '68rem',
      'shadows.card': 'none',
      'motion.duration': '0ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-aldervance-hero',
      title: 'Alder & Vance pillars',
      filename: 'aldervance-hero.svg',
      altText: 'Four classical pillars under a pediment, drawn in navy and oxblood.',
      description: 'Original pillar illustration for the Alder & Vance homepage hero.',
    }),
    mediaDef({
      id: 'media-aldervance-mark',
      title: 'Alder & Vance scales mark',
      filename: 'aldervance-mark.svg',
      kind: 'graphic',
      altText: 'A balanced scale in navy and oxblood.',
      description: 'Scales mark used across the practice site.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-aldervance-library',
      title: 'Alder & Vance library shelves',
      filename: 'aldervance-library.svg',
      altText: 'A shelf of law books in navy, oxblood, and slate.',
      description: 'Library artwork for the insights pages.',
    }),
    mediaDef({
      id: 'media-aldervance-seal',
      title: 'Alder & Vance seal',
      filename: 'aldervance-seal.svg',
      altText: 'A round seal with the initials A and V.',
      description: 'Practice seal used on engagement documents and the about page.',
      width: 800,
      height: 800,
    }),
  ],
  members: [
    {
      email: 'ealder@aldervance.example',
      displayName: 'Eleanor Alder',
      handle: 'eleanor-alder',
      bio: 'Partner. Estates and family counsel for twenty-two years; writes wills people can actually read.',
      roleTitle: 'Partner — Estates & Family',
    },
    {
      email: 'mvance@aldervance.example',
      displayName: 'Marcus Vance',
      handle: 'marcus-vance',
      bio: 'Partner. Small-business counsel: formation, contracts, and the disputes better settled early.',
      roleTitle: 'Partner — Business',
    },
  ],
  pages: [
    {
      title: 'About Alder & Vance',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'A two-partner practice built on plain language and written fees.',
      body: '## The practice\n\nAlder & Vance is a two-partner practice serving families and small businesses. We keep the client list short enough that both partners know every matter in the building, and we write our documents so the client can read them without a translator.\n\n### How we work\n\n- Every engagement begins with a written fee agreement — flat where the work allows it, capped where it does not.\n- One partner owns your matter. You will never be handed to whoever is free.\n- We return calls within one business day. It is a small promise and we keep it like a big one.\n\nNothing on this site is legal advice, and reading it does not make us your lawyers. That relationship starts with a signed engagement, after a conflicts check — the consultation page explains the steps.',
      status: 'published',
    },
    {
      title: 'Fees & Engagement Disclosure',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary:
        'How fees work, what the consultation is and is not, and the confidentiality rules of this site.',
      body: '## Fees & engagement\n\n### The consultation\n\nThe first consultation is a conversation, not a commitment — for either side. We check conflicts first, listen second, and quote in writing third. If we are not the right firm, we say so and suggest who is.\n\n### Fee posture\n\nEstate documents and business formation are flat-fee, quoted in the engagement letter. Ongoing counsel is billed against a written cap. We do not bill for the call where you ask what something will cost.\n\n### This website\n\nThis site provides general information about the law, not legal advice about your situation. The consultation form collects contact details and a general topic only — please do not send case facts or documents through it. Confidential information belongs in the engagement, after the conflicts check, through the channels the engagement letter names.\n\nThis page is the starter copy the site shipped with; the firm replaces it with its executed policies before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Alder & Vance',
      contactEmail: 'office@aldervance.example',
      note: 'Consultation requests are kept only as long as needed to respond and to run the conflicts check the firm is required to run.',
    }),
  ],
  articles: [
    {
      title: 'The Will You Can Read Is the Will That Works',
      slug: 'will-you-can-read',
      canonicalPath: '/articles/will-you-can-read',
      summary:
        'If your family needs a lawyer to interpret your will at the kitchen table, the will has already failed once.',
      body: 'A will has two audiences: the court, and your family at the kitchen table the week after the funeral. Most wills are written for the first audience and abandoned by the second.\n\nPlain language is not the enemy of legal precision. A sentence your executor understands is a sentence that gets executed as written; a paragraph of inherited boilerplate is an invitation to guess, and guesses in grief become disputes.\n\nOur drafting standard is simple: every document leaves this office readable aloud by the person it protects. The legal machinery is all there — it is just wearing its working clothes.',
      tags: ['estates', 'plain-language'],
      publishedAt: new Date(Date.now() - 86400000 * 8).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Three Clauses That Decide Small-Business Disputes',
      slug: 'three-clauses',
      canonicalPath: '/articles/three-clauses',
      summary:
        'Payment terms, change orders, and the exit — the clauses nobody reads until they are the whole case.',
      body: 'Small-business disputes rarely turn on exotic law. They turn on three clauses that were skimmed at signing.\n\n**Payment terms** decide who finances the job. "Net 30" with no late provision is a suggestion; the contract should say what happens on day 31.\n\n**Change orders** decide whether scope creep becomes a fight. Work added by handshake is priced by memory later, and memories differ.\n\n**The exit** decides how partners separate when the business works — and when it does not. The cheapest time to write the divorce is at the wedding, when everyone still likes each other.\n\nNone of this requires a large firm. It requires reading three clauses like they matter, because eventually they are the only ones that do.',
      tags: ['business', 'contracts'],
      publishedAt: new Date(Date.now() - 86400000 * 22).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'What a Conflicts Check Is, and Why We Run It First',
      slug: 'conflicts-check',
      canonicalPath: '/articles/conflicts-check',
      summary:
        'Before we hear your matter, we check whether we have ever stood on the other side of it. Here is why.',
      body: 'Every consultation at this firm begins with a step clients rarely see: the conflicts check. Before we learn the details of your matter, we search our records for the people and businesses involved, to be certain we have never represented the other side.\n\nIt is why the consultation form on this site asks only for a general topic. The less you tell us before the check, the cleaner the check — and if a conflict ever did appear, you would want to learn it before you had told us anything that matters.\n\nIt takes a day. It protects you more than it protects us, and any firm that skips it to seem faster is telling you something about its other habits.',
      tags: ['the-practice', 'ethics'],
      publishedAt: new Date(Date.now() - 86400000 * 36).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Alder Practice Area Template',
      path: '__template__/practice-area',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-area-hero',
          'publisher.hero',
          shell({
            title: 'Practice area',
            body: 'What this area covers, who it is for, and what the first step looks like.',
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-area-body',
          'publisher.rich-content',
          shell({
            title: 'The work',
            body: 'The matters we take in this area, the ones we refer out, and the documents involved.',
          }),
        ),
        blk(
          'tpl-area-cta',
          'publisher.cta',
          shell({
            title: 'Start with a consultation',
            body: 'Conflicts check first, conversation second, written quote third.',
            link: lnk('/contact', 'Request a consultation'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Alder Insight Template',
      path: '__template__/insight',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-insight-hero',
          'publisher.hero',
          shell({
            title: 'Insight title',
            body: 'General information, plainly written. Not advice about your situation.',
            media: lnk('/starter-assets/aldervance-library.svg', 'Library shelves'),
          }),
        ),
        blk(
          'tpl-insight-body',
          'publisher.rich-content',
          shell({ title: 'The piece', body: 'Short paragraphs, defined terms, no fog.' }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Practice Area Index',
      path: '__pattern__/practice-area-index',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-areas',
          'publisher.service-list',
          shell({
            title: 'Practice areas',
            service1Name: 'Estates & wills',
            service1Description:
              'Wills, powers of attorney, and estate administration in plain language.',
            service1Price: 'Flat fee, quoted in writing',
            service2Name: 'Small-business counsel',
            service2Description: 'Formation, contracts, and disputes better settled early.',
            service2Price: 'Flat or capped, quoted in writing',
            service3Name: 'Family matters',
            service3Description: 'Measured counsel for the matters families bring a lawyer.',
            service3Price: 'Quoted after consultation',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Confidentiality Notice',
      path: '__pattern__/confidentiality-notice',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-confidentiality',
          'publisher.callout',
          shell({
            title: 'Before you write to us',
            body: 'Please do not send case details or documents through this site. The consultation form asks for contact details and a general topic only; confidential information belongs in the engagement, after the conflicts check.',
            tone: 'info',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Attorney Roster',
      path: '__pattern__/attorney-roster',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-attorneys',
          'publisher.team',
          shell({
            title: 'The partners',
            member1Name: 'Eleanor Alder',
            member1Role: 'Partner — Estates & Family',
            member1Bio:
              'Twenty-two years of estates and family counsel; writes wills people can read.',
            member2Name: 'Marcus Vance',
            member2Role: 'Partner — Business',
            member2Bio: 'Formation, contracts, and early settlements for small businesses.',
            width: 'standard',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'aldervance',
    brand: 'Alder & Vance',
    tagline: 'Counsel in plain language.',
    announcement: {
      message: 'Now scheduling consultations for the new quarter.',
      ctaLabel: 'Request a consultation',
      href: '/contact',
    },
    nav: [
      { label: 'Practice Areas', href: '/practice-areas' },
      { label: 'Attorneys', href: '/attorneys' },
      { label: 'Insights', href: '/articles' },
      { label: 'About', href: '/about' },
    ],
    cta: {
      title: 'Start with a conversation',
      body: 'Conflicts check first; written quote before any work.',
      href: '/contact',
      label: 'Request a consultation',
    },
    footerColumns: [
      {
        title: 'Practice',
        items: [
          { label: 'Practice areas', href: '/practice-areas' },
          { label: 'Attorneys', href: '/attorneys' },
          { label: 'Insights', href: '/articles' },
        ],
      },
      {
        title: 'Engage',
        items: [
          { label: 'Request a consultation', href: '/contact' },
          { label: 'Fees & engagement', href: '/disclosure' },
          { label: 'About', href: '/about' },
        ],
      },
    ],
    legalText: '© Alder & Vance LLP. General information, not legal advice.',
  }),
  layouts: [
    {
      name: 'Alder & Vance Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Counsel in plain language, fees in writing.',
            body: 'Alder & Vance is a two-partner practice for families and small businesses: estates, contracts, and the matters in between. Every engagement starts with a conflicts check and a written fee agreement.',
            link: lnk('/practice-areas', 'See the practice areas'),
            media: lnk('/starter-assets/aldervance-hero.svg', 'Classical pillars'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-areas',
          'publisher.service-list',
          shell({
            title: 'Practice areas',
            service1Name: 'Estates & wills',
            service1Description:
              'Wills, powers of attorney, and estate administration in plain language.',
            service1Price: 'Flat fee, quoted in writing',
            service2Name: 'Small-business counsel',
            service2Description: 'Formation, contracts, and disputes better settled early.',
            service2Price: 'Flat or capped, quoted in writing',
            service3Name: 'Family matters',
            service3Description: 'Measured counsel for the matters families bring a lawyer.',
            service3Price: 'Quoted after consultation',
            background: 'surface',
          }),
        ),
        blk(
          'home-partners',
          'publisher.team',
          shell({
            title: 'The partners',
            body: 'Two partners, every matter known to both.',
            member1Name: 'Eleanor Alder',
            member1Role: 'Partner — Estates & Family',
            member1Bio: 'Twenty-two years of estates and family counsel.',
            member2Name: 'Marcus Vance',
            member2Role: 'Partner — Business',
            member2Bio: 'Formation, contracts, and early settlements.',
          }),
        ),
        blk(
          'home-notice',
          'publisher.callout',
          shell({
            title: 'A note on this site',
            body: 'This site is general information, not legal advice. Writing to us does not make us your lawyers; the engagement does, after the conflicts check.',
            tone: 'info',
          }),
        ),
      ],
    },
    {
      name: 'Alder Practice Areas',
      path: '/practice-areas',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'areas-hero',
          'publisher.hero',
          shell({
            title: 'Practice areas',
            body: 'Three areas, practiced deeply. Work outside them is referred to firms we trust, and we say so in the first conversation.',
          }),
        ),
        blk(
          'areas-list',
          'publisher.service-list',
          shell({
            title: 'The areas',
            service1Name: 'Estates & wills',
            service1Description:
              'Wills written to be read at a kitchen table, powers of attorney, and estate administration handled with the family in the room.',
            service1Price: 'Flat fee, quoted in writing',
            service2Name: 'Small-business counsel',
            service2Description:
              'Formation, owner agreements, contracts, and disputes — with the three clauses read like they matter.',
            service2Price: 'Flat or capped, quoted in writing',
            service3Name: 'Family matters',
            service3Description:
              'Measured, private counsel for the matters families bring a lawyer, handled by a partner from first call to last signature.',
            service3Price: 'Quoted after consultation',
          }),
        ),
        blk(
          'areas-detail-link',
          'publisher.cta',
          shell({
            title: 'Estates, in depth',
            body: 'How our estate work runs, document by document.',
            link: lnk('/practice-areas/estates', 'See the estates page'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Alder Estates Detail',
      path: '/practice-areas/estates',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'estates-hero',
          'publisher.hero',
          shell({
            title: 'Estates & wills',
            body: 'A will your family can read, powers that work when they are needed, and administration that keeps the kitchen-table peace.',
            link: lnk('/contact', 'Request a consultation'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'estates-body',
          'publisher.rich-content',
          shell({
            title: 'What the work includes',
            body: 'The estate engagement covers the will, financial and healthcare powers of attorney, and a letter of instruction your executor can actually follow. We review beneficiary designations against the documents — the step whose absence undoes more estates than any drafting error. Flat fee, quoted in the engagement letter, including the signing session and the original-document vault copy.',
          }),
        ),
        blk(
          'estates-reading',
          'publisher.cta',
          shell({
            title: 'Read first',
            body: 'Why the will you can read is the will that works — our drafting standard, explained.',
            link: lnk('/articles/will-you-can-read', 'Read the insight'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Alder Attorneys',
      path: '/attorneys',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'attorneys-hero',
          'publisher.hero',
          shell({
            title: 'Attorneys',
            body: 'Two partners. The person you meet is the person who does the work.',
            media: lnk('/starter-assets/aldervance-seal.svg', 'Practice seal'),
          }),
        ),
        blk(
          'attorneys-team',
          'publisher.team',
          shell({
            title: 'The partners',
            member1Name: 'Eleanor Alder',
            member1Role: 'Partner — Estates & Family',
            member1Bio:
              'Estates and family counsel for twenty-two years. Founded the practice on the plain-language drafting standard.',
            member2Name: 'Marcus Vance',
            member2Role: 'Partner — Business',
            member2Bio:
              'Small-business counsel: formation, contracts, and disputes settled early where settling serves the client.',
          }),
        ),
      ],
    },
    {
      name: 'Alder Contact',
      path: '/contact',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'contact-hero',
          'publisher.hero',
          shell({
            title: 'Request a consultation',
            body: 'Contact details and a general topic — nothing more. We run the conflicts check, then respond within one business day.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        blk(
          'contact-notice',
          'publisher.callout',
          shell({
            title: 'Please do not send case details',
            body: 'Confidential information belongs in the engagement, after the conflicts check. The form below is deliberately limited.',
            tone: 'info',
            width: 'standard',
          }),
        ),
        formBlk('contact-form', intakeForm, { width: 'standard' }),
        blk(
          'contact-office',
          'publisher.contact-info',
          shell({
            title: 'The office',
            phone: '(555) 014-6110',
            email: 'office@aldervance.example',
            address: 'Suite 400, Alder Building — by appointment',
            width: 'standard',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'Alder & Vance',
      voice:
        'That page is not part of the record — it does not exist on this site. Head back to the homepage, or review the practice areas; everything we publish is listed there.',
    }),
  ],
  forms: [intakeForm],
}
