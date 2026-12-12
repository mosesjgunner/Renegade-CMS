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
 * Local services flagship kit — Hartwell Home Repair.
 *
 * Journey (draft §6.1): services -> quote request -> recorded lead.
 * The quote form is a real installed form (forms module): a
 * submission creates a contact and a follow-up task through the
 * form's declared intake actions.
 */

const quoteForm: StarterFormDef = {
  ref: 'quote-request',
  name: 'Quote Request',
  title: 'Request a quote',
  template: 'quote-request',
  publicPath: '/forms/quote-request',
  consentText:
    'Hartwell Home Repair uses these details only to prepare and send your quote. We do not sell or share them.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    {
      key: 'phone',
      type: 'text',
      label: 'Phone (optional)',
      helpText: 'Only used if email bounces and the job is time-sensitive.',
    },
    {
      key: 'service',
      type: 'text',
      required: true,
      label: 'What do you need done?',
      helpText: 'Kitchen, bathroom, deck, roof, or the thing that just broke.',
    },
    {
      key: 'details',
      type: 'textarea',
      required: true,
      label: 'Tell us about the job',
      helpText: 'Rough size, age of the house, and anything already leaking, sagging, or sparking.',
    },
    { key: 'start_date', type: 'date', label: 'Ideal start date (optional)' },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New quote request — call back within one business day' },
  ],
}

export const localServicesStarter: StarterDefinition = {
  id: 'local-services',
  name: 'Hartwell Home Repair',
  archetype: 'local-services',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A working site for a local home-repair contractor: service pages, real project stories, posted hours, and a quote-request form that records every lead.',
  description:
    'Local services flagship kit. A homeowner lands on a service, reads how the work runs, and sends a quote request through a real installed form; the submission becomes a contact and a follow-up task for the crew. Distinct blueprint-and-timber art direction, licensed-and-insured disclosure, and a branded 404.',
  features: [
    'Services listing and a full service-detail page family',
    'Quote-request form installed with the starter (contact + task intake)',
    'Project story articles with before/after framing',
    'Business hours and service-area patterns',
    'Licensing and insurance disclosure page',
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
      { label: 'Services', href: '/services' },
      { label: 'Our Work', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Contact', href: '/contact' },
      { label: 'Get a Quote', href: '/request-quote' },
    ],
    footer: [
      { label: 'Services', href: '/services' },
      { label: 'Request a Quote', href: '/request-quote' },
      { label: 'Licensing & Insurance', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Hartwell Home Repair',
    siteDescription: 'Kitchens, bathrooms, decks, and the repairs that cannot wait — done right.',
    footerText:
      'Hartwell Home Repair LLC. Licensed and insured. Serving the metro area since 2009.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f4f1ea',
      'color.surface': '#ffffff',
      'color.ink': '#1c2420',
      'color.accent': '#166534',
      'color.focus': '#166534',
      'color.muted': '#5b6660',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
      'spacing.relaxed': '3rem',
      'radii.normal': '0.25rem',
      'widths.content': '72rem',
      'shadows.card': 'none',
      'motion.duration': '100ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-hartwell-hero',
      title: 'Hartwell blueprint house illustration',
      filename: 'hartwell-hero.svg',
      altText: 'A house outline drawn on blueprint grid paper.',
      description: 'Original blueprint-style house illustration for the Hartwell homepage hero.',
    }),
    mediaDef({
      id: 'media-hartwell-work',
      title: 'Hartwell project volume bars',
      filename: 'hartwell-work.svg',
      altText: 'Rising bars suggesting a growing book of completed jobs.',
      description: 'Abstract bar artwork for Hartwell service pages.',
    }),
    mediaDef({
      id: 'media-hartwell-badge',
      title: 'Hartwell wrench badge',
      filename: 'hartwell-badge.svg',
      kind: 'graphic',
      altText: 'A wrench mark on a deep green field.',
      description: 'Hartwell badge artwork used on project stories.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-hartwell-project',
      title: 'Hartwell before and after framing',
      filename: 'hartwell-project.svg',
      altText: 'Two panels side by side: a worn room and the same room refinished.',
      description: 'Before-and-after panel artwork for project story articles.',
    }),
  ],
  members: [
    {
      email: 'dale@hartwell.example',
      displayName: 'Dale Hartwell',
      handle: 'dale-hartwell',
      bio: 'Owner and master carpenter. Third-generation builder; still answers the phone himself.',
      roleTitle: 'Owner, Master Carpenter',
    },
    {
      email: 'rosa@hartwell.example',
      displayName: 'Rosa Delgado',
      handle: 'rosa-delgado',
      bio: 'Project coordinator. Keeps schedules honest and homeowners informed at every step.',
      roleTitle: 'Project Coordinator',
    },
  ],
  pages: [
    {
      title: 'About Hartwell Home Repair',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'A family-run repair and remodeling crew, in the trade since 2009.',
      body: '## Built on referrals\n\nHartwell Home Repair started in 2009 with a pickup truck, a miter saw, and one rule: leave every house cleaner than we found it. Sixteen years later the crew is bigger and the rule has not changed.\n\nMost of our work comes from neighbors telling neighbors. We publish our license and insurance details on this site, we put every quote in writing, and we do not ask for final payment until the walkthrough is done and the homeowner is satisfied.\n\n### How we work\n\n- One crew, start to finish — we do not hand your job to strangers.\n- Written quotes with line items, not allowances and surprises.\n- A named coordinator you can reach by phone, not a ticket queue.',
      status: 'published',
    },
    {
      title: 'Licensing, Insurance & Warranty',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'License numbers, insurance coverage, and the warranty behind every job.',
      body: '## Licensing & insurance disclosure\n\nHartwell Home Repair LLC is a licensed residential contractor. License and insurance certificate numbers are printed on every written quote and are available on request before any work is scheduled.\n\n### Coverage\n\n- General liability insurance carried on every job, residential and light commercial.\n- Workers\u2019 compensation coverage for every crew member on site.\n- Permits pulled in the homeowner\u2019s name where the jurisdiction requires them.\n\n### Warranty\n\nWorkmanship is warranted for two years from the completion walkthrough. Manufacturer warranties on materials and fixtures pass through to the homeowner in full.\n\nThis disclosure is the starter copy the site shipped with; the owner replaces the general statements with their actual license and certificate numbers before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Hartwell Home Repair',
      contactEmail: 'office@hartwell.example',
      note: 'Quote requests are kept with the job file they belong to, so warranty questions years later can be answered from the record.',
    }),
  ],
  articles: [
    {
      title: 'Before You Sign: How to Vet a Contractor in One Afternoon',
      slug: 'vet-a-contractor',
      canonicalPath: '/articles/vet-a-contractor',
      summary:
        'License lookup, insurance certificates, and the three questions that separate pros from pickup-truck guesses.',
      body: 'Every spring we get the same call: a homeowner hired the cheapest bid, the crew vanished mid-job, and now the kitchen is a construction zone with no end date. Almost all of it was avoidable in one afternoon of checking.\n\n### The checks that matter\n\n1. **License lookup.** Your state licensing board has a free online lookup. If the number on the quote does not match the name on the door, stop.\n2. **Insurance certificates.** Ask for them directly from the insurer, not a photocopy from the contractor. A real pro expects this question.\n3. **The walkthrough question.** Ask how final payment is tied to the completion walkthrough. Vague answers here predict vague endings.\n\nWe publish our own license and insurance summary on this site because we think every contractor should. If a bid feels rushed, it is.',
      tags: ['homeowner-guide', 'hiring'],
      publishedAt: new Date(Date.now() - 86400000 * 5).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'The Twice-a-Year Checklist That Prevents Expensive Repairs',
      slug: 'twice-a-year-checklist',
      canonicalPath: '/articles/twice-a-year-checklist',
      summary:
        'Caulk, filters, shutoff valves, and the gutter walk — the small jobs that keep the big ones away.',
      body: 'The most expensive repairs we make almost always started as a ten-minute task somebody meant to get to. This is the checklist we hand every homeowner at the completion walkthrough.\n\n### Spring\n\n- Clear gutters and check downspout extensions — water should land six feet from the foundation.\n- Re-caulk tub and shower seams; failed caulk is the number one cause of hidden bathroom rot.\n- Test every shutoff valve so you know they work before you need them.\n\n### Fall\n\n- Swap HVAC filters and note the size on the furnace door for next time.\n- Drain and store exterior hoses; a frozen hose bib is a burst pipe with extra steps.\n- Walk the roof line from the ground with binoculars and look for lifted shingles.\n\nNone of this needs us. That is the point — we would rather meet you on a remodel than on an emergency.',
      tags: ['maintenance', 'homeowner-guide'],
      publishedAt: new Date(Date.now() - 86400000 * 19).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Project Story: A 1978 Kitchen, Kept Honest',
      slug: 'kitchen-1978',
      canonicalPath: '/articles/kitchen-1978',
      summary:
        'Original cabinets refinished instead of replaced, one wall moved, and a budget that finished where it started.',
      body: 'The homeowners wanted a new kitchen. What they had was better than they thought: solid oak cabinets from 1978, a floor plan one wall away from working, and wiring that needed honest attention.\n\n### What we did\n\n- Refinishing instead of replacement kept the original cabinets and saved the largest line in the budget.\n- One non-structural wall moved six feet, opening the kitchen to the dining room without touching the roof load.\n- Every outlet and the panel schedule were brought to current code while the walls were open — the part nobody photographs and everybody lives with.\n\nThe written quote and the final invoice matched to the dollar, because the surprises were found during the estimate walk, not after the demolition.',
      tags: ['project-story', 'kitchens'],
      publishedAt: new Date(Date.now() - 86400000 * 33).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Hartwell Service Detail Template',
      path: '__template__/service-detail',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-service-hero',
          'publisher.hero',
          shell({
            title: 'Service name',
            body: 'One honest paragraph about what this service covers, what it does not, and who it is for.',
            link: lnk('/request-quote', 'Request a quote'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-service-scope',
          'publisher.rich-content',
          shell({
            title: 'What is included',
            body: 'List the scope line by line: materials, permits, cleanup, and the walkthrough at the end.',
          }),
        ),
        blk(
          'tpl-service-steps',
          'publisher.steps',
          shell({
            title: 'How it runs',
            step1Title: 'Estimate walk',
            step1Text:
              'We measure, photograph, and find the surprises before the quote, not after.',
            step2Title: 'Written quote',
            step2Text: 'Line items, materials named, and the total in writing.',
            step3Title: 'The work',
            step3Text: 'One crew, daily cleanup, and a coordinator you can call.',
            step4Title: 'Walkthrough',
            step4Text: 'Final payment is tied to the completion walkthrough.',
          }),
        ),
      ],
    },
    {
      name: 'Hartwell Project Story Template',
      path: '__template__/project-story',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-project-media',
          'publisher.hero-media',
          shell({
            title: 'Project story',
            body: 'The before and after, and the decisions in between.',
            media: lnk('/starter-assets/hartwell-project.svg', 'Before and after panels'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-project-body',
          'publisher.rich-content',
          shell({
            title: 'What we did',
            body: 'Name the scope, the surprises, and how the final invoice compared with the written quote.',
          }),
        ),
        blk(
          'tpl-project-cta',
          'publisher.cta',
          shell({
            title: 'Have a project like this?',
            body: 'Send the details and we will walk it with you.',
            link: lnk('/request-quote', 'Request a quote'),
            variant: 'contained',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Quote Request Band',
      path: '__pattern__/quote-request-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-quote-heading',
          'publisher.rich-content',
          shell({
            title: 'Get it in writing',
            body: 'Tell us what is broken, worn out, or dreamed up. Quotes are written, line-itemed, and free.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('pat-quote-form', quoteForm, { width: 'standard' }),
      ],
    },
    {
      name: 'Pattern: Hours & Service Area Strip',
      path: '__pattern__/hours-area-strip',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-hours',
          'publisher.business-hours',
          shell({
            title: 'Office & dispatch hours',
            mondayHours: '7:00 AM – 5:00 PM',
            tuesdayHours: '7:00 AM – 5:00 PM',
            wednesdayHours: '7:00 AM – 5:00 PM',
            thursdayHours: '7:00 AM – 5:00 PM',
            fridayHours: '7:00 AM – 5:00 PM',
            saturdayHours: 'Emergency calls only',
            width: 'standard',
          }),
        ),
        blk(
          'pat-area-contact',
          'publisher.contact-info',
          shell({
            title: 'Reach the office',
            phone: '(555) 014-2900',
            email: 'office@hartwell.example',
            address: 'Serving the metro area within 40 miles of the shop',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Trust Checklist',
      path: '__pattern__/trust-checklist',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-trust-certs',
          'publisher.certifications',
          shell({
            title: 'On paper, before we start',
            cert1Label: 'Licensed residential contractor',
            cert1Detail: 'License details printed on every written quote.',
            cert2Label: 'Insured on every job',
            cert2Detail:
              'General liability and workers\u2019 compensation, certificates on request.',
            cert3Label: 'Two-year workmanship warranty',
            cert3Detail: 'In writing, from the completion walkthrough.',
            width: 'standard',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'hartwell',
    brand: 'Hartwell Home Repair',
    tagline: 'Repairs and remodels, done right.',
    announcement: {
      message: 'Spring scheduling is open — written quotes are always free.',
      ctaLabel: 'Request a quote',
      href: '/request-quote',
    },
    nav: [
      { label: 'Services', href: '/services' },
      { label: 'Our Work', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Contact', href: '/contact' },
    ],
    cta: {
      title: 'Ready when you are',
      body: 'One call, one walk, one written quote.',
      href: '/request-quote',
      label: 'Request a quote',
    },
    footerColumns: [
      {
        title: 'Services',
        items: [
          { label: 'All services', href: '/services' },
          { label: 'Kitchen remodels', href: '/services/kitchen-remodel' },
          { label: 'Request a quote', href: '/request-quote' },
        ],
      },
      {
        title: 'Company',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Project stories', href: '/articles' },
          { label: 'Licensing & insurance', href: '/disclosure' },
        ],
      },
    ],
    legalText: '© Hartwell Home Repair LLC. Licensed and insured.',
  }),
  layouts: [
    {
      name: 'Hartwell Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Repairs and remodels, done right the first time.',
            body: 'Hartwell Home Repair is a family-run crew for kitchens, bathrooms, decks, and the repairs that cannot wait. Written quotes, one crew start to finish, and a walkthrough before final payment — since 2009.',
            link: lnk('/request-quote', 'Request a quote'),
            media: lnk('/starter-assets/hartwell-hero.svg', 'Blueprint house illustration'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-services',
          'publisher.service-list',
          shell({
            title: 'What we do',
            body: 'Every job starts with an estimate walk and ends with a walkthrough.',
            service1Name: 'Kitchen remodels',
            service1Description: 'Cabinets kept or replaced, layouts that cook the way you do.',
            service1Price: 'Written quote per project',
            service2Name: 'Bathroom remodels',
            service2Description:
              'Waterproofing done right, tile that stays put, fans that actually vent.',
            service2Price: 'Written quote per project',
            service3Name: 'Decks & porches',
            service3Description: 'New builds and honest repairs, footings below the frost line.',
            service3Price: 'Written quote per project',
            service4Name: 'Repairs that cannot wait',
            service4Description:
              'Leaks, rot, doors that will not close, and the list every house keeps.',
            service4Price: 'Flat trip fee, quoted before work',
          }),
        ),
        blk(
          'home-steps',
          'publisher.steps',
          shell({
            title: 'How a job runs',
            step1Title: 'Estimate walk',
            step1Text: 'We measure, photograph, and find the surprises before the quote.',
            step2Title: 'Written quote',
            step2Text: 'Line items and named materials. The total does not drift.',
            step3Title: 'The work',
            step3Text: 'One crew, daily cleanup, a coordinator who answers the phone.',
            step4Title: 'Walkthrough',
            step4Text: 'We walk it together. Final payment follows the walkthrough.',
            background: 'surface',
          }),
        ),
        blk(
          'home-features',
          'publisher.feature-grid',
          shell({
            title: 'Why neighbors call us back',
            feature1Title: 'Licensed & insured',
            feature1Text: 'Details published on this site and printed on every quote.',
            feature1Icon: 'shield',
            feature2Title: 'One crew, start to finish',
            feature2Text: 'The people who quote the job are the people who do the job.',
            feature2Icon: 'users',
            feature3Title: 'Two-year warranty',
            feature3Text: 'Workmanship warranted in writing for two years.',
            feature3Icon: 'check',
          }),
        ),
        blk(
          'home-story',
          'publisher.hero-media',
          shell({
            title: 'From the job book',
            body: 'Project stories with the scope, the surprises, and how the invoice compared with the quote.',
            media: lnk('/starter-assets/hartwell-project.svg', 'Before and after panels'),
            link: lnk('/articles/kitchen-1978', 'Read the 1978 kitchen story'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Hartwell Services',
      path: '/services',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'services-hero',
          'publisher.hero',
          shell({
            title: 'Services',
            body: 'Four kinds of work, one standard: if we would not sign our name to it in our own house, it does not ship in yours.',
            link: lnk('/request-quote', 'Request a quote'),
          }),
        ),
        blk(
          'services-list',
          'publisher.service-list',
          shell({
            title: 'The full list',
            service1Name: 'Kitchen remodels',
            service1Description:
              'Cabinet refinish or replacement, counters, lighting, and layouts reworked around how the household actually cooks.',
            service1Price: 'Written quote per project',
            service2Name: 'Bathroom remodels',
            service2Description:
              'Full waterproofing systems, tile, ventilation that vents outside, and fixtures set to last.',
            service2Price: 'Written quote per project',
            service3Name: 'Decks & porches',
            service3Description:
              'New decks, porch rebuilds, railing and stair repairs, with footings dug below the frost line.',
            service3Price: 'Written quote per project',
            service4Name: 'Roofing repairs',
            service4Description:
              'Leak tracing, flashing, and shingle repair. Full re-roofs are referred to two roofers we trust, and we say so up front.',
            service4Price: 'Flat trip fee, quoted before work',
            service5Name: 'Doors, windows & rot repair',
            service5Description:
              'The unglamorous work that keeps water out and heat in: sills, frames, trim, and structural rot.',
            service5Price: 'Hourly with a written cap',
            service6Name: 'Handyman lists',
            service6Description:
              'Bring the list. Half-day and full-day bookings for the dozen small jobs every house accumulates.',
            service6Price: 'Half-day and full-day rates',
          }),
        ),
        blk(
          'services-detail-link',
          'publisher.cta',
          shell({
            title: 'Kitchen on your mind?',
            body: 'See exactly how a Hartwell kitchen remodel runs, scope by scope.',
            link: lnk('/services/kitchen-remodel', 'See the kitchen service page'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Hartwell Kitchen Remodel',
      path: '/services/kitchen-remodel',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'kitchen-hero',
          'publisher.hero',
          shell({
            title: 'Kitchen remodels',
            body: 'Keep the cabinets or start over — we will tell you honestly which one your kitchen deserves, and put both prices in writing.',
            link: lnk('/request-quote', 'Request a quote'),
            media: lnk('/starter-assets/hartwell-work.svg', 'Project artwork'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'kitchen-scope',
          'publisher.rich-content',
          shell({
            title: 'What a Hartwell kitchen includes',
            body: 'Cabinet refinishing or replacement, counters measured twice, electrical brought to current code while the walls are open, plumbing moved only where the layout earns it, and a floor leveled before anything pretty goes on top of it. Cleanup is daily, not eventual. The completion walkthrough covers every drawer, door, and dimmer before final payment.',
          }),
        ),
        blk(
          'kitchen-story-link',
          'publisher.cta',
          shell({
            title: 'A real one, start to finish',
            body: 'The 1978 kitchen we refinished instead of replacing — and what it did to the budget.',
            link: lnk('/articles/kitchen-1978', 'Read the project story'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Hartwell Request a Quote',
      path: '/request-quote',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'quote-hero',
          'publisher.hero',
          shell({
            title: 'Request a quote',
            body: 'Tell us about the job. A person — usually Rosa — reads every request and calls back within one business day.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('quote-form', quoteForm, { width: 'standard' }),
        blk(
          'quote-after',
          'publisher.rich-content',
          shell({
            title: 'What happens next',
            body: 'We call to schedule the estimate walk, walk the job with you, and send a written, line-itemed quote. No obligation, no pressure, and no quote that quietly grows later.',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Hartwell Contact',
      path: '/contact',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'contact-hero',
          'publisher.hero',
          shell({
            title: 'Contact the shop',
            body: 'Call, write, or send the quote form — whichever is easiest. The office answers during dispatch hours.',
          }),
        ),
        blk(
          'contact-info',
          'publisher.contact-info',
          shell({
            title: 'Office',
            phone: '(555) 014-2900',
            email: 'office@hartwell.example',
            address: 'Hartwell Home Repair — serving the metro area within 40 miles',
          }),
        ),
        blk(
          'contact-hours',
          'publisher.business-hours',
          shell({
            title: 'Dispatch hours',
            mondayHours: '7:00 AM – 5:00 PM',
            tuesdayHours: '7:00 AM – 5:00 PM',
            wednesdayHours: '7:00 AM – 5:00 PM',
            thursdayHours: '7:00 AM – 5:00 PM',
            fridayHours: '7:00 AM – 5:00 PM',
            saturdayHours: 'Emergency calls only',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'Hartwell Home Repair',
      voice:
        'That page is not on this site — maybe the link was measured once and cut wrong. Head back to the homepage, or call the office and we will point you the right way.',
    }),
  ],
  forms: [quoteForm],
}
