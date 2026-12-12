import type { StarterDefinition } from '../contracts'
import { blk, kitGlobals, legalPages, lnk, mediaDef, notFoundLayout, shell } from './shared'

/**
 * Nonprofit flagship kit — Open Table Alliance.
 *
 * Journey (draft §6.9): mission -> campaign -> donation. The
 * donation campaign installs through the same machinery as the
 * campaign starter, with the Alliance's own goal, tiers, and a
 * financial-transparency disclosure that says where money goes in
 * plain percentages of effort, not invented outcomes.
 */

export const nonprofitStarter: StarterDefinition = {
  id: 'nonprofit',
  name: 'Open Table Alliance',
  archetype: 'nonprofit',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A food-security nonprofit site: mission, a live donation campaign, volunteer pathways, and financial transparency in plain language.',
  description:
    'Nonprofit flagship kit. A supporter reads the mission, follows the campaign, and gives through the platform donation flow; a neighbor finds the pantry schedule; a volunteer finds the door. Sunrise-and-table art direction in persimmon and ink.',
  features: [
    'Donation campaign installed through the campaign machinery',
    'Pantry schedule and volunteer page families',
    'Financial transparency disclosure (how funds are used, in plain language)',
    'Impact reporting as articles, dated and specific',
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
      { label: 'Our Work', href: '/our-work' },
      { label: 'Pantry Schedule', href: '/pantry' },
      { label: 'Volunteer', href: '/volunteer' },
      { label: 'Reports', href: '/articles' },
      { label: 'Donate', href: '/donate' },
    ],
    footer: [
      { label: 'Donate', href: '/donate' },
      { label: 'Financial Transparency', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'Open Table Alliance',
    siteDescription: 'Neighborhood food security: pantries, gardens, and a table with room on it.',
    footerText:
      'Open Table Alliance is a community nonprofit. Donations are tax-deductible to the extent allowed by law; our transparency page shows how funds are used.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#faf6ee',
      'color.surface': '#ffffff',
      'color.ink': '#26221a',
      'color.accent': '#c2410c',
      'color.focus': '#c2410c',
      'color.muted': '#6e675a',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'Georgia, serif',
      'spacing.relaxed': '3.5rem',
      'radii.normal': '0.75rem',
      'widths.content': '72rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '150ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-opentable-hero',
      title: 'Open Table sunrise',
      filename: 'opentable-hero.svg',
      altText: 'A sunrise rising over a long table line.',
      description: 'Original sunrise artwork for the Open Table homepage hero.',
    }),
    mediaDef({
      id: 'media-opentable-bowls',
      title: 'Open Table bowls',
      filename: 'opentable-bowls.svg',
      altText: 'Three bowls in persimmon, ochre, and green.',
      description: 'Bowl artwork for the pantry and campaign pages.',
    }),
    mediaDef({
      id: 'media-opentable-mark',
      title: 'Open Table mark',
      filename: 'opentable-mark.svg',
      kind: 'graphic',
      altText: 'A round sun held over two arcs, like hands over a table.',
      description: 'Open Table mark used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-opentable-route',
      title: 'Open Table delivery route',
      filename: 'opentable-route.svg',
      altText: 'A dotted route connecting three stops.',
      description: 'Route artwork for the delivery program pages.',
    }),
  ],
  members: [
    {
      email: 'grace@opentable.example',
      displayName: 'Grace Lindon',
      handle: 'grace-lindon',
      bio: 'Director. Ran a school cafeteria for a decade; runs the Alliance like everyone is coming to lunch — because they are.',
      roleTitle: 'Director',
    },
    {
      email: 'omar@opentable.example',
      displayName: 'Omar Haddad',
      handle: 'omar-haddad',
      bio: 'Logistics coordinator. Routes the truck, knows every pantry lead by name, wastes nothing.',
      roleTitle: 'Logistics Coordinator',
    },
  ],
  pages: [
    {
      title: 'About Open Table Alliance',
      slug: 'about',
      canonicalPath: '/about',
      summary:
        'Neighbors feeding neighbors: three pantries, a delivery route, and twelve garden beds.',
      body: '## The Alliance\n\nOpen Table Alliance is a neighborhood food-security nonprofit: three pantry sites, a home-delivery route for elders and disabled neighbors, and twelve community garden beds whose harvest goes to the pantries first.\n\nWe are deliberately unglamorous. The work is logistics — trucks, shelves, schedules, and the discipline of showing up every week whether or not anyone is watching.\n\n### How decisions get made\n\nPantry leads from each site sit on the operations council with the director. The budget is published on this site, and the annual report is written to be read by the people who stock the shelves.',
      status: 'published',
    },
    {
      title: 'Financial Transparency',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary:
        'Where donations go, how the Alliance is governed, and where the audited numbers live.',
      body: '## Financial transparency\n\n### How funds are used\n\nDonations fund food purchases, the delivery route\u2019s fuel and maintenance, pantry site costs, and a small staff. The current annual report — published on this site each spring — breaks spending down by program with the actual figures, and our filings are public documents we will happily walk any donor through.\n\n### Governance\n\nThe Alliance is governed by a volunteer board; pantry leads sit on the operations council. No board member is compensated. Fundraising is done by staff and volunteers, never by commissioned callers — if someone phones you claiming to raise money for us for a percentage, it is not us.\n\n### Donation handling\n\nOnline donations are processed through this site\u2019s donation flow and acknowledged by email receipt. Monthly donors can pause or cancel at any time from their receipt link; we do not make leaving a maze.\n\nThis page is the starter copy the site shipped with; the Alliance replaces it with its filed figures before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'Open Table Alliance',
      contactEmail: 'hello@opentable.example',
      note: 'Donor records are kept for receipting and tax acknowledgment. Pantry guest information is never collected at the door and never sold or shared — neighbors are guests, not data.',
    }),
  ],
  articles: [
    {
      title: 'The Winter Stocking Report',
      slug: 'winter-stocking-report',
      canonicalPath: '/articles/winter-stocking-report',
      summary:
        'What the pantries stocked for winter, what it cost, and the two items we got wrong last year.',
      body: 'Winter is the pantry\u2019s honest season: gardens sleep, donations spike in December and thin by February, and the delivery route runs in the weather. This report covers what we stocked, what it cost, and what we learned.\n\nLast year we overbought canned pumpkin (hope is not a storage strategy) and underbought cooking oil, which guests request constantly and donors rarely think of. Both errors are corrected in this year\u2019s plan, in writing, here.\n\nThe full figures — pounds, dollars, and cost per household served — are in the annual report. This summary exists because most people will read a page, not a filing, and transparency that nobody reads is just filing.',
      tags: ['reports', 'pantry'],
      publishedAt: new Date(Date.now() - 86400000 * 5).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'How the Delivery Route Works',
      slug: 'delivery-route',
      canonicalPath: '/articles/delivery-route',
      summary:
        'Forty stops, one truck, zero missed Tuesdays: the logistics of getting groceries to porches.',
      body: 'The delivery route serves neighbors who cannot come to a pantry: elders, disabled neighbors, and families whose work hours are pantry hours. It runs Tuesdays and Fridays, forty stops, one truck, and a route order Omar has refined for three years.\n\nGuests choose from the same shelves as the pantry — a choice list, not a pre-packed box — because dignity includes preferences. Drivers are volunteers in pairs; the route has not missed a scheduled day in two years, including the ice week, which the truck accomplished at nine miles an hour and considerable stubbornness.\n\nReferrals come from clinics, schools, and neighbors. If someone on your street could use the route, the volunteer page explains how to connect them — with their permission, always.',
      tags: ['programs', 'delivery'],
      publishedAt: new Date(Date.now() - 86400000 * 18).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'What the Garden Beds Grew This Year',
      slug: 'garden-beds',
      canonicalPath: '/articles/garden-beds',
      summary:
        'Twelve beds, one very ambitious tomato season, and the harvest ledger — weighed, not estimated.',
      body: 'The twelve community beds are grown by neighborhood crews, and the harvest goes to the pantries first. This year\u2019s ledger is kept the way the pantries keep everything: weighed at the gate, written down, and published.\n\nTomatoes were the triumph and the glut — three weeks in August when every pantry guest went home with tomatoes whether they asked or not. Greens were the steady success. The experimental melon bed is recorded as educational.\n\nNext year\u2019s plan adds storage crops — potatoes, onions, winter squash — because the winter report keeps teaching the same lesson: the pantry\u2019s hardest months are grown in the summer\u2019s choices.',
      tags: ['programs', 'gardens'],
      publishedAt: new Date(Date.now() - 86400000 * 31).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Open Table Report Template',
      path: '__template__/impact-report',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-report-hero',
          'publisher.hero',
          shell({
            title: 'Report title',
            body: 'The period covered, the programs reported, and where the full figures live.',
            media: lnk('/starter-assets/opentable-bowls.svg', 'Three bowls'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-report-body',
          'publisher.rich-content',
          shell({
            title: 'What happened',
            body: 'Numbers first, stories second, mistakes included by name.',
          }),
        ),
      ],
    },
    {
      name: 'Open Table Program Template',
      path: '__template__/program-page',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-program-hero',
          'publisher.hero',
          shell({
            title: 'Program name',
            body: 'Who it serves, when it runs, and how to reach it.',
            media: lnk('/starter-assets/opentable-route.svg', 'A delivery route'),
          }),
        ),
        blk(
          'tpl-program-cta',
          'publisher.cta',
          shell({
            title: 'Support this work',
            body: 'Donations keep the shelves stocked and the truck running.',
            link: lnk('/donate', 'Donate'),
            variant: 'contained',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Campaign Progress',
      path: '__pattern__/campaign-progress',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-campaign',
          'publisher.donation',
          shell({
            title: 'Stock the Shelves for Winter',
            body: 'The winter campaign funds food purchases for the three pantry sites and the delivery route through February.',
            link: lnk('/donate', 'Give to the campaign'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Pantry Schedule Strip',
      path: '__pattern__/pantry-schedule',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-pantry-hours',
          'publisher.business-hours',
          shell({
            title: 'Pantry hours — all sites',
            body: 'No appointment, no paperwork at the door. Bring a bag if you have one; we have them if you do not.',
            tuesdayHours: '10:00 AM – 1:00 PM',
            thursdayHours: '10:00 AM – 1:00 PM',
            saturdayHours: '9:00 AM – 12:00 PM',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Volunteer Invitation',
      path: '__pattern__/volunteer-invitation',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-volunteer',
          'publisher.cta',
          shell({
            title: 'Two hours a week moves a lot of food',
            body: 'Drivers, shelf-stockers, garden crews, and one person who is good at spreadsheets — the volunteer page lists every open role honestly.',
            link: lnk('/volunteer', 'See volunteer roles'),
            variant: 'contained',
            width: 'standard',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'opentable',
    brand: 'Open Table Alliance',
    tagline: 'Neighbors feeding neighbors.',
    announcement: {
      message: 'The winter campaign is open: help stock the shelves through February.',
      ctaLabel: 'Donate',
      href: '/donate',
    },
    nav: [
      { label: 'Our Work', href: '/our-work' },
      { label: 'Pantry', href: '/pantry' },
      { label: 'Volunteer', href: '/volunteer' },
      { label: 'Reports', href: '/articles' },
    ],
    cta: {
      title: 'Keep the table set',
      body: 'Every donation becomes food on shelves within the month.',
      href: '/donate',
      label: 'Donate',
    },
    footerColumns: [
      {
        title: 'Programs',
        items: [
          { label: 'Our work', href: '/our-work' },
          { label: 'Pantry schedule', href: '/pantry' },
          { label: 'Volunteer', href: '/volunteer' },
        ],
      },
      {
        title: 'Trust',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Financial transparency', href: '/disclosure' },
          { label: 'Reports', href: '/articles' },
        ],
      },
    ],
    legalText: '© Open Table Alliance. A community nonprofit; donations acknowledged by receipt.',
  }),
  layouts: [
    {
      name: 'Open Table Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'A table with room on it.',
            body: 'Open Table Alliance runs three neighborhood pantries, a home-delivery route, and twelve garden beds — neighbors feeding neighbors, every week, in the open. The budget is published. The shelves are the report.',
            link: lnk('/donate', 'Donate'),
            media: lnk('/starter-assets/opentable-hero.svg', 'Sunrise over a table'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-campaign',
          'publisher.donation',
          shell({
            title: 'Stock the Shelves for Winter',
            body: 'The winter campaign funds food purchases for the three pantry sites and the delivery route through February — the months donations thin and need does not.',
            link: lnk('/donate', 'Give to the campaign'),
            variant: 'contained',
          }),
        ),
        blk(
          'home-programs',
          'publisher.feature-grid',
          shell({
            title: 'The work',
            feature1Title: 'Three pantries',
            feature1Text: 'Open three days a week, no paperwork at the door.',
            feature1Icon: 'heart',
            feature2Title: 'Delivery route',
            feature2Text: 'Groceries to porches for neighbors who cannot come to us.',
            feature2Icon: 'map-pin',
            feature3Title: 'Garden beds',
            feature3Text: 'Twelve beds, grown by neighbors, harvested to the pantries first.',
            feature3Icon: 'leaf',
            background: 'surface',
          }),
        ),
        blk(
          'home-report',
          'publisher.hero-media',
          shell({
            title: 'Read the winter stocking report',
            body: 'What we stocked, what it cost, and the two items we got wrong last year — corrected in writing.',
            media: lnk('/starter-assets/opentable-bowls.svg', 'Three bowls'),
            link: lnk('/articles/winter-stocking-report', 'Read the report'),
            variant: 'split',
          }),
        ),
      ],
    },
    {
      name: 'Open Table Our Work',
      path: '/our-work',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'work-hero',
          'publisher.hero',
          shell({
            title: 'Our work',
            body: 'Logistics, mostly: trucks, shelves, schedules, and showing up. Here is each program, plainly.',
            media: lnk('/starter-assets/opentable-route.svg', 'A delivery route'),
          }),
        ),
        blk(
          'work-programs',
          'publisher.service-list',
          shell({
            title: 'Programs',
            service1Name: 'Neighborhood pantries',
            service1Description:
              'Three sites, three days a week. Guests choose their own food from real shelves.',
            service1Price: 'Open to all neighbors',
            service2Name: 'Home delivery route',
            service2Description:
              'Choice-list groceries delivered to elders and disabled neighbors, Tuesdays and Fridays.',
            service2Price: 'By referral, always free',
            service3Name: 'Community garden beds',
            service3Description:
              'Twelve beds grown by neighborhood crews; harvest to the pantries first.',
            service3Price: 'Crews open each spring',
          }),
        ),
        blk(
          'work-volunteer-link',
          'publisher.cta',
          shell({
            title: 'The programs run on volunteers',
            body: 'Two hours a week, in a role that fits. See what is open.',
            link: lnk('/volunteer', 'Volunteer roles'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Open Table Pantry',
      path: '/pantry',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pantry-hero',
          'publisher.hero',
          shell({
            title: 'Pantry schedule',
            body: 'All three sites keep the same hours. No appointment, no paperwork at the door, no questions beyond "do you need a bag?"',
            media: lnk('/starter-assets/opentable-bowls.svg', 'Three bowls'),
          }),
        ),
        blk(
          'pantry-hours',
          'publisher.business-hours',
          shell({
            title: 'Hours — all sites',
            tuesdayHours: '10:00 AM – 1:00 PM',
            thursdayHours: '10:00 AM – 1:00 PM',
            saturdayHours: '9:00 AM – 12:00 PM',
          }),
        ),
        blk(
          'pantry-note',
          'publisher.rich-content',
          shell({
            title: 'First visit?',
            body: 'Come as you are. Guests shop the shelves with a cart like any store — that is deliberate. If getting here is the hard part, ask about the delivery route; referrals are welcome from neighbors, with the guest\u2019s permission.',
          }),
        ),
      ],
    },
    {
      name: 'Open Table Volunteer',
      path: '/volunteer',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'volunteer-hero',
          'publisher.hero',
          shell({
            title: 'Volunteer',
            body: 'Every role below is real, open, and described the way the shift actually goes. Two hours a week is the standard ask.',
            link: lnk('/donate', 'Or support with a donation'),
          }),
        ),
        blk(
          'volunteer-roles',
          'publisher.service-list',
          shell({
            title: 'Open roles',
            service1Name: 'Route driver (pairs)',
            service1Description:
              'Tuesday or Friday mornings, riding with a partner. License required; stubbornness in ice provided.',
            service1Price: '4 hours/week',
            service2Name: 'Shelf stocker',
            service2Description:
              'Pantry mornings: stocking, dating, and keeping the shelves shoppable.',
            service2Price: '2 hours/week',
            service3Name: 'Garden crew',
            service3Description: 'Seasonal. Planting, weeding, harvest weighing on Saturdays.',
            service3Price: '3 hours/week, spring–fall',
            service4Name: 'The spreadsheet person',
            service4Description:
              'One person who enjoys a clean ledger for the harvest and inventory counts. You know who you are.',
            service4Price: '2 hours/week, remote-friendly',
          }),
        ),
        blk(
          'volunteer-how',
          'publisher.rich-content',
          shell({
            title: 'How to start',
            body: 'Come to any pantry session and ask for the site lead, or write to hello@opentable.example. New volunteers shadow one shift before taking a role — the work is simple, and the shadowing is how the standards travel.',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'Open Table Alliance',
      voice:
        'That page is not on the shelf — it does not exist on this site. Head back to the homepage; the pantry schedule and the campaign are both linked there.',
    }),
  ],
  donationCampaign: {
    title: 'Stock the Shelves for Winter',
    slug: 'stock-the-shelves-winter',
    purpose:
      'Fund food purchases for the three pantry sites and the home-delivery route through February — the months donations thin and need does not.',
    goalMinor: '45000',
    currency: 'USD',
    suggestedTiersMinor: ['2500', '7500', '15000', '25000'],
    complianceDisclosure:
      'Open Table Alliance is a community nonprofit. Donations are tax-deductible to the extent allowed by law. Campaign funds are used for food purchases, delivery-route fuel and maintenance, and pantry site costs; the annual report publishes actual spending by program. Suggested tiers: $25 stocks roughly one pantry shelf of staples; $75 fuels the delivery route for roughly a week; $250 covers roughly one full pantry session\u2019s food purchase across all three sites.',
  },
}
