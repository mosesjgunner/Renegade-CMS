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
 * Creator portfolio flagship kit — June Calloway Studio.
 *
 * Journey (draft §6.4): gallery -> print detail -> commission or
 * contact. The commission inquiry is a real installed form; the
 * newsletter block is the platform's own subscribe route. Prices
 * are the sample artist's own print prices, stated plainly.
 */

const commissionForm: StarterFormDef = {
  ref: 'commission',
  name: 'Commission Inquiry',
  title: 'Ask about a commission',
  template: 'contact',
  publicPath: '/forms/commission',
  consentText:
    'June Calloway Studio uses these details only to reply about commissions. Your sketch ideas stay yours; nothing is used or shared.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    {
      key: 'idea',
      type: 'textarea',
      required: true,
      label: 'What are you imagining?',
      helpText:
        'Subject, size, where it will live, and any deadline. Rough is fine — that is what sketches are for.',
    },
    {
      key: 'budget',
      type: 'text',
      label: 'Budget range (optional)',
      helpText:
        'Commissions start at $450 for a small original. A range helps me propose the right size.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New commission inquiry — reply with sketch availability' },
  ],
}

export const creatorPortfolioStarter: StarterDefinition = {
  id: 'creator-portfolio',
  name: 'June Calloway Studio',
  archetype: 'creator',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'An illustrator\u2019s portfolio: gallery, print notes, a commissions page with honest pricing posture, and a studio letter.',
  description:
    'Creator portfolio flagship kit. A visitor browses the gallery, reads how prints and commissions actually work, and writes through a real installed form. Loose brush-stroke art direction on warm paper — a working artist\u2019s site, not a template with pictures dropped in.',
  features: [
    'Gallery and print page family',
    'Commission inquiry form installed with the starter (contact + task intake)',
    'Licensing terms written for illustrators (who keeps what rights)',
    'Studio letter signup through the platform subscribe route',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['forms'],
    optionalModules: ['newsletter', 'media-studio'],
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
      { label: 'Gallery', href: '/gallery' },
      { label: 'Prints', href: '/prints' },
      { label: 'Commissions', href: '/commissions' },
      { label: 'Notes', href: '/articles' },
      { label: 'About', href: '/about' },
    ],
    footer: [
      { label: 'Gallery', href: '/gallery' },
      { label: 'Commissions', href: '/commissions' },
      { label: 'Licensing', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'June Calloway Studio',
    siteDescription: 'Illustration, prints, and commissions — drawn slowly, shipped carefully.',
    footerText: 'June Calloway Studio. All artwork © the artist; licensing terms on this site.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#fbfaf7',
      'color.surface': '#ffffff',
      'color.ink': '#23201c',
      'color.accent': '#7c3aed',
      'color.focus': '#7c3aed',
      'color.muted': '#6b6459',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'Georgia, serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '0.75rem',
      'widths.content': '70rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '200ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-calloway-hero',
      title: 'Calloway brush strokes',
      filename: 'calloway-hero.svg',
      altText: 'Loose brush strokes in violet, ochre, and teal across warm paper.',
      description: 'Original brush-stroke artwork for the Calloway homepage hero.',
    }),
    mediaDef({
      id: 'media-calloway-palette',
      title: 'Calloway palette swatches',
      filename: 'calloway-palette.svg',
      kind: 'graphic',
      altText: 'Five paint swatches standing in a row.',
      description: 'Palette artwork used as the studio mark.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-calloway-print',
      title: 'Calloway framed print',
      filename: 'calloway-print.svg',
      altText: 'A framed print with a violet circle and an ochre horizon line.',
      description: 'Print-page artwork showing a framed piece.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-calloway-wall',
      title: 'Calloway gallery wall',
      filename: 'calloway-wall.svg',
      altText: 'Four framed pieces arranged as a small gallery wall.',
      description: 'Gallery-wall artwork for the gallery page.',
      width: 800,
      height: 800,
    }),
  ],
  members: [
    {
      email: 'june@calloway.example',
      displayName: 'June Calloway',
      handle: 'june-calloway',
      bio: 'Illustrator. Ink first, color second, deadlines third — but they all get done.',
      roleTitle: 'Illustrator',
    },
  ],
  pages: [
    {
      title: 'About June Calloway',
      slug: 'about',
      canonicalPath: '/about',
      summary: 'Illustrator of small moments and large weather, working from a one-room studio.',
      body: '## The studio\n\nI draw the moments that happen between the events: the kettle before the conversation, the platform before the train. Ink first, because ink makes you commit; color second, because color is where the weather lives.\n\nMy prints are made in small runs in the studio — I mix, pull, trim, and sign them myself, which is why they ship in batches and why a sold-out print is actually sold out.\n\n### Commissions\n\nA few commissions a quarter, mostly portraits of houses, boats, and beloved ordinary places. The commissions page explains the whole process and what it costs before you write.',
      status: 'published',
    },
    {
      title: 'Licensing & Rights Disclosure',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary: 'Who owns what: prints, commissions, and licensing, in plain language.',
      body: '## Licensing & rights\n\n### Prints\n\nBuying a print buys the physical piece. The copyright stays with the artist — a print on your wall is yours; the image is not yours to reproduce, put on merchandise, or use commercially.\n\n### Commissions\n\nA commission buys the original artwork and the right to display it. Reproduction rights are licensed separately, in writing, when a piece is headed for a book cover, a label, or a wall bigger than the original.\n\n### Licensing inquiries\n\nEditors and art directors: most existing pieces are available to license. Write through the commission form and say it is a licensing question — the reply comes with rates and terms, not a form letter.\n\nThis page is the starter copy the site shipped with; the artist replaces it with their own terms before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'June Calloway Studio',
      contactEmail: 'june@calloway.example',
      note: 'Commission inquiries are kept with the commission file; your sketch ideas remain yours and are never used for another client\u2019s piece.',
    }),
  ],
  articles: [
    {
      title: 'Ink First: Why I Commit Before I Color',
      slug: 'ink-first',
      canonicalPath: '/articles/ink-first',
      summary: 'Pencil lets you lie to yourself. Ink makes the drawing tell the truth early.',
      body: 'Every piece in the gallery started as an ink drawing, and most of them started three times. Ink is unforgiving in the useful way: the line is the line, and if the composition does not work in black, no amount of violet weather will save it.\n\nSo the first hour of any piece is ink only, usually at the kitchen table, usually with the reference photo face-down after the first look. What survives that hour earns its color.\n\nThe prints keep the ink layer visible on purpose. I like art that shows its decisions.',
      tags: ['process', 'studio-notes'],
      publishedAt: new Date(Date.now() - 86400000 * 4).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'How a Print Run Works (and Why They Sell Out)',
      slug: 'how-a-print-run-works',
      canonicalPath: '/articles/how-a-print-run-works',
      summary:
        'Small runs, signed by hand, shipped in batches — the unglamorous logistics of a one-person studio.',
      body: 'A print run here is twenty to forty pieces, pulled in the studio over two or three days. I number and sign each one, let them cure flat, and ship in a single weekly batch so nothing spends a weekend in a sorting depot.\n\nWhen a run sells out it is genuinely gone — the screens and plates are retired, because a "limited" run that quietly reprints is neither. Popular pieces sometimes return as a new edition, drawn again rather than reprinted, and the edition notes say so.\n\nIf you missed one, the studio letter is the reliable way to hear about the next run before it opens.',
      tags: ['prints', 'studio-notes'],
      publishedAt: new Date(Date.now() - 86400000 * 15).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Commission Diary: A House Portrait, Start to Finish',
      slug: 'commission-diary-house',
      canonicalPath: '/articles/commission-diary-house',
      summary:
        'Six weeks, three sketches, one beloved porch — a commission told from the drawing table.',
      body: 'The inquiry was one line: "the house my grandmother lived in, before it sells." That is the whole brief for the best commissions — a place, and a feeling with a deadline.\n\nWeek one was sketches: three angles, the porch winning easily. Week two the client chose and asked for the clothesline to stay in, which told me everything about what the piece was for. The ink took a day; the color took three, mostly sky.\n\nIt shipped flat, insured, with the rejected sketches included — they belong with the piece. The client wrote back that her mother cried. Commissions like this are why the form asks what you are imagining, not what size you want.',
      tags: ['commissions', 'studio-notes'],
      publishedAt: new Date(Date.now() - 86400000 * 28).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Calloway Gallery Piece Template',
      path: '__template__/gallery-piece',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-piece-media',
          'publisher.hero-media',
          shell({
            title: 'Piece title',
            body: 'Medium, size, year — and the one sentence about what it is of.',
            media: lnk('/starter-assets/calloway-print.svg', 'A framed print'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-piece-body',
          'publisher.rich-content',
          shell({
            title: 'About this piece',
            body: 'Where it was drawn, what the weather was doing, and what almost went wrong.',
          }),
        ),
        blk(
          'tpl-piece-cta',
          'publisher.cta',
          shell({
            title: 'Want something drawn for you?',
            body: 'Commissions open a few times a year; the inquiry form is always open.',
            link: lnk('/commissions', 'Ask about a commission'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Calloway Studio Note Template',
      path: '__template__/studio-note',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-note-hero',
          'publisher.hero',
          shell({ title: 'Note title', body: 'One honest paragraph to open.' }),
        ),
        blk(
          'tpl-note-body',
          'publisher.rich-content',
          shell({ title: 'The note', body: 'Specifics over slogans, always.' }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Gallery Wall',
      path: '__pattern__/gallery-wall',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-wall',
          'publisher.hero-media',
          shell({
            title: 'The gallery wall',
            body: 'Current pieces and recent prints, hung the way they hang in the studio.',
            media: lnk('/starter-assets/calloway-wall.svg', 'A small gallery wall'),
            link: lnk('/gallery', 'Browse the gallery'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Commission Steps',
      path: '__pattern__/commission-steps',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-commission-steps',
          'publisher.steps',
          shell({
            title: 'How a commission runs',
            step1Title: 'Inquiry',
            step1Text: 'Tell me the place and the feeling. Rough is fine.',
            step2Title: 'Sketches',
            step2Text: 'Two or three ink sketches to choose from, within two weeks.',
            step3Title: 'The piece',
            step3Text: 'Ink, then color, with one progress photo at the halfway point.',
            step4Title: 'Delivery',
            step4Text:
              'Shipped flat and insured — rejected sketches included, they belong with it.',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Studio Letter Band',
      path: '__pattern__/studio-letter-band',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-letter',
          'publisher.newsletter-cta',
          shell({
            title: 'The studio letter',
            body: 'One letter a month: new prints before they open, commission slots, and what is on the drawing table.',
            link: lnk('/subscribe', 'Join the studio letter'),
            alignment: 'center',
            width: 'standard',
            variant: 'contained',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'calloway',
    brand: 'June Calloway Studio',
    tagline: 'Illustration and prints.',
    announcement: {
      message: 'The winter print run is open until the edition sells out.',
      ctaLabel: 'See the prints',
      href: '/prints',
    },
    nav: [
      { label: 'Gallery', href: '/gallery' },
      { label: 'Prints', href: '/prints' },
      { label: 'Commissions', href: '/commissions' },
      { label: 'Notes', href: '/articles' },
    ],
    cta: {
      title: 'A place you love, drawn?',
      body: 'Commissions open a few times a year — the inquiry form is always open.',
      href: '/commissions',
      label: 'Ask about a commission',
    },
    footerColumns: [
      {
        title: 'Work',
        items: [
          { label: 'Gallery', href: '/gallery' },
          { label: 'Prints', href: '/prints' },
          { label: 'Commissions', href: '/commissions' },
        ],
      },
      {
        title: 'Studio',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Notes', href: '/articles' },
          { label: 'Licensing', href: '/disclosure' },
        ],
      },
    ],
    legalText: '© June Calloway. Artwork shown is the artist\u2019s own.',
  }),
  layouts: [
    {
      name: 'Calloway Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'Small moments, large weather.',
            body: 'I am June Calloway, an illustrator working in ink and color from a one-room studio. I draw the moments between the events — and make prints and commissions for people who love a place.',
            link: lnk('/gallery', 'Browse the gallery'),
            media: lnk('/starter-assets/calloway-hero.svg', 'Loose brush strokes'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-wall',
          'publisher.hero-media',
          shell({
            title: 'On the wall now',
            body: 'The current gallery: originals, the winter print run, and one very large sky.',
            media: lnk('/starter-assets/calloway-wall.svg', 'A small gallery wall'),
            link: lnk('/gallery', 'See the gallery'),
            variant: 'split',
          }),
        ),
        blk(
          'home-process',
          'publisher.feature-grid',
          shell({
            title: 'How the work is made',
            feature1Title: 'Ink first',
            feature1Text: 'Every piece commits in black before it earns its color.',
            feature1Icon: 'spark',
            feature2Title: 'Small runs',
            feature2Text: 'Prints pulled, numbered, and signed in the studio — then retired.',
            feature2Icon: 'check',
            feature3Title: 'Rights in plain language',
            feature3Text: 'Who owns what is published on this site, not buried in a PDF.',
            feature3Icon: 'shield',
            background: 'surface',
          }),
        ),
        blk(
          'home-letter',
          'publisher.newsletter-cta',
          shell({
            title: 'The studio letter',
            body: 'Print runs open to the letter first. One email a month, written at the drawing table.',
            link: lnk('/subscribe', 'Join the studio letter'),
            alignment: 'center',
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Calloway Gallery',
      path: '/gallery',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'gallery-hero',
          'publisher.hero',
          shell({
            title: 'Gallery',
            body: 'Originals and editions. Each piece page tells you the medium, the size, and whether it is available — no games, no "price on request" for prints.',
            media: lnk('/starter-assets/calloway-wall.svg', 'A small gallery wall'),
          }),
        ),
        blk(
          'gallery-piece',
          'publisher.hero-media',
          shell({
            title: 'Featured: Winter Sky, Large',
            body: 'Ink and watercolor. The biggest sky I have drawn; the studio wall had to be rearranged for it.',
            media: lnk('/starter-assets/calloway-print.svg', 'A framed print'),
            link: lnk('/prints', 'See prints & pricing'),
            variant: 'split',
          }),
        ),
        blk(
          'gallery-note',
          'publisher.rich-content',
          shell({
            title: 'A note on availability',
            body: 'Originals are one of one. When an original sells, its page says so and stays up as part of the record — I would rather show a honest "sold" than quietly swap the wall.',
          }),
        ),
      ],
    },
    {
      name: 'Calloway Prints',
      path: '/prints',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'prints-hero',
          'publisher.hero',
          shell({
            title: 'Prints',
            body: 'Small runs, pulled and signed in the studio, shipped flat in a weekly batch. Prices are the prices — listed per size, shipping included in the country.',
            media: lnk('/starter-assets/calloway-print.svg', 'A framed print'),
          }),
        ),
        blk(
          'prints-list',
          'publisher.service-list',
          shell({
            title: 'Current editions',
            body: 'Availability is as of this week\u2019s batch; a sold-out edition is retired, not quietly reprinted.',
            service1Name: 'Winter Sky — small (8×10)',
            service1Description: 'Edition of 40, signed and numbered.',
            service1Price: '$45',
            service2Name: 'Winter Sky — large (16×20)',
            service2Description: 'Edition of 20, signed and numbered.',
            service2Price: '$120',
            service3Name: 'Platform, Before the Train (11×14)',
            service3Description: 'Edition of 30, signed and numbered.',
            service3Price: '$85',
            width: 'standard',
          }),
        ),
        blk(
          'prints-how',
          'publisher.rich-content',
          shell({
            title: 'How ordering works',
            body: 'Write through the commission form and say which print — this studio takes orders personally rather than through a cart, so a human confirms availability and shipping before any payment. It is slower than a buy button and kinder than a sold-out surprise.',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Calloway Commissions',
      path: '/commissions',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'commissions-hero',
          'publisher.hero',
          shell({
            title: 'Commissions',
            body: 'Portraits of houses, boats, storefronts, and beloved ordinary places. A few a quarter, taken in order, drawn properly.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        blk(
          'commissions-steps',
          'publisher.steps',
          shell({
            title: 'How a commission runs',
            step1Title: 'Inquiry',
            step1Text: 'Tell me the place and the feeling. Rough is fine.',
            step2Title: 'Sketches',
            step2Text: 'Two or three ink sketches to choose from, within two weeks.',
            step3Title: 'The piece',
            step3Text: 'Ink, then color, with one progress photo halfway.',
            step4Title: 'Delivery',
            step4Text: 'Shipped flat and insured, rejected sketches included.',
            width: 'standard',
          }),
        ),
        blk(
          'commissions-pricing',
          'publisher.callout',
          shell({
            title: 'Pricing posture',
            body: 'Commissions start at $450 for a small original and are quoted in writing after the sketches — the quote depends on size and complexity, never on how emotional the brief is. A deposit of one third books the slot.',
            tone: 'info',
            width: 'standard',
          }),
        ),
        formBlk('commissions-form', commissionForm, { width: 'standard' }),
      ],
    },
    notFoundLayout({
      brand: 'June Calloway Studio',
      voice:
        'That page never made it off the sketch pad — it is not on this site. Head back to the homepage, or browse the gallery; everything finished lives there.',
    }),
  ],
  forms: [commissionForm],
}
