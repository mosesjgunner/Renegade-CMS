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
 * Membership community flagship kit — The Makers Guild.
 *
 * Journey (draft §6.10): landing -> join -> member access. Joining
 * runs through the platform's own member routes (member standing is
 * per-site, option C); the application form is a real installed
 * form for the workshop-track application, and the code of conduct
 * is published as the community's disclosure.
 */

const applicationForm: StarterFormDef = {
  ref: 'workshop-application',
  name: 'Workshop Track Application',
  title: 'Apply for the workshop track',
  template: 'application',
  publicPath: '/forms/workshop-application',
  consentText:
    'The Makers Guild uses these details only to review your workshop-track application. We do not sell or share them.',
  consentRevision: '2026-12-11',
  fields: [
    { key: 'name', type: 'text', required: true, label: 'Your name' },
    { key: 'email', type: 'email', required: true, label: 'Email address' },
    {
      key: 'craft',
      type: 'text',
      required: true,
      label: 'Your craft or trade',
      helpText: 'Wood, metal, fiber, code, clay — or the one you are here to learn.',
    },
    {
      key: 'experience',
      type: 'textarea',
      required: true,
      label: 'What have you made, and what do you want to make here?',
      helpText: 'Honest answers beat impressive ones. Beginners who say so get the good mentors.',
    },
  ],
  actions: [
    { type: 'create-contact', emailField: 'email', nameField: 'name' },
    { type: 'create-task', title: 'New workshop application — mentor review' },
  ],
}

export const membershipCommunityStarter: StarterDefinition = {
  id: 'membership-community',
  name: 'The Makers Guild',
  archetype: 'membership',
  version: '1.0.0',
  themeId: 'neutral-starter',
  summary:
    'A makerspace membership site: join pathways, workshop tracks, a published code of conduct, and member stories.',
  description:
    'Membership flagship kit. A visitor reads what the Guild is, picks a membership path, and applies for the workshop track through a real installed form; general membership joins through the platform\u2019s member routes. Interlocking-circle art direction in teal, ochre, and navy — a community that makes things, drawn as one.',
  features: [
    'Membership pathway and pricing page family',
    'Workshop-track application form installed with the starter (contact + task intake)',
    'Code of conduct published as the community disclosure',
    'Member stories as articles, written with the members',
    'Branded, owner-editable 404 layout',
  ],
  requirements: {
    presentation: '^1.0.0',
    requiredModules: ['forms', 'community'],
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
      { label: 'Membership', href: '/membership' },
      { label: 'Workshops', href: '/workshops' },
      { label: 'Stories', href: '/articles' },
      { label: 'About', href: '/about' },
      { label: 'Join', href: '/join' },
    ],
    footer: [
      { label: 'Membership', href: '/membership' },
      { label: 'Code of Conduct', href: '/disclosure' },
      { label: 'Privacy Policy', href: '/privacy' },
      { label: 'Terms of Service', href: '/terms' },
    ],
  },
  siteSettings: {
    siteName: 'The Makers Guild',
    siteDescription: 'A shared workshop and a community that teaches what it knows.',
    footerText:
      'The Makers Guild. Members own their projects and their data; the Guild owns the roof and the coffee debt.',
    themeId: 'neutral-starter',
    themeTokens: {
      'color.canvas': '#f4f4f2',
      'color.surface': '#ffffff',
      'color.ink': '#1f1f23',
      'color.accent': '#0f766e',
      'color.focus': '#0f766e',
      'color.muted': '#5f6066',
      'typography.body': 'system-ui, sans-serif',
      'typography.display': 'system-ui, sans-serif',
      'spacing.relaxed': '3rem',
      'radii.normal': '1rem',
      'widths.content': '74rem',
      'shadows.card': '0 2px 8px #00000020',
      'motion.duration': '150ms',
    },
  },
  media: [
    mediaDef({
      id: 'media-makersguild-hero',
      title: 'Makers Guild interlocking circles',
      filename: 'makersguild-hero.svg',
      altText: 'Three interlocking circles in teal, ochre, and navy.',
      description: 'Original interlocking-circles artwork for the Guild homepage hero.',
    }),
    mediaDef({
      id: 'media-makersguild-bench',
      title: 'Makers Guild workbench',
      filename: 'makersguild-bench.svg',
      altText: 'A workbench with projects in progress.',
      description: 'Workbench artwork for the workshop pages.',
    }),
    mediaDef({
      id: 'media-makersguild-mark',
      title: 'Makers Guild knot mark',
      filename: 'makersguild-mark.svg',
      kind: 'graphic',
      altText: 'Two interlaced rings in teal and ochre.',
      description: 'Guild knot mark used across the kit.',
      width: 800,
      height: 800,
    }),
    mediaDef({
      id: 'media-makersguild-members',
      title: 'Makers Guild member wall',
      filename: 'makersguild-members.svg',
      altText: 'A grid of member circles in the Guild colors.',
      description: 'Member-wall artwork for the community pages.',
      width: 800,
      height: 800,
    }),
  ],
  members: [
    {
      email: 'bea@makersguild.example',
      displayName: 'Bea Fontaine',
      handle: 'bea-fontaine',
      bio: 'Guild steward. Cabinetmaker; runs orientation and the sharp-tools certification.',
      roleTitle: 'Guild Steward',
    },
    {
      email: 'kenji@makersguild.example',
      displayName: 'Kenji Mori',
      handle: 'kenji-mori',
      bio: 'Electronics mentor. Fixes the laser cutter, teaches the soldering night, fears nothing with a schematic.',
      roleTitle: 'Electronics Mentor',
    },
  ],
  pages: [
    {
      title: 'About The Makers Guild',
      slug: 'about',
      canonicalPath: '/about',
      summary:
        'A shared workshop where members teach what they know and borrow what they do not own.',
      body: '## The Guild\n\nThe Makers Guild is a shared workshop: benches, tools, and a community of people who make things — furniture, electronics, textiles, software, and one extremely serious sourdough subculture.\n\nThe Guild runs on a simple trade: members get access to tools too big or specialized to own, and in return they teach. Every workshop track is led by a member; every member is expected at the teaching bench eventually.\n\n### Who it is for\n\nBeginners who will say so (they get the good mentors), working craftspeople who need the big tools, and anyone whose kitchen table has suffered enough.',
      status: 'published',
    },
    {
      title: 'Code of Conduct & Community Standards',
      slug: 'disclosure',
      canonicalPath: '/disclosure',
      summary:
        'The rules of the room: safety first, tools shared, people respected — enforced, not decorative.',
      body: '## Code of conduct\n\n### Safety is the first rule\n\nCertification before solo use of the sharp, hot, or spinning tools — no exceptions for experience claimed elsewhere. Eye protection in the shop, always. A member who sees an unsafe setup says so, and that is thanked, never resented.\n\n### The room belongs to everyone\n\nHarassment, intimidation, and exclusionary behavior end memberships. The Guild is deliberately mixed — ages, trades, politics, and skill levels — and the price of the big tools is behaving like it.\n\n### Shared tools, shared care\n\nTools are cleaned and returned by the member who used them. Break something? Report it the same day; the Guild budgets for honest breakage and bills only for silence.\n\n### Enforcement\n\nThe steward team enforces this code, with warnings for the small things and removal for the serious ones. Decisions can be appealed to the member council, whose ruling is final and published to the membership in summary.\n\nThis page is the starter copy the site shipped with; the Guild replaces it with its adopted code before launch.',
      status: 'published',
    },
    ...legalPages({
      brand: 'The Makers Guild',
      contactEmail: 'stewards@makersguild.example',
      note: 'Workshop applications are kept with the membership file. Member project photos are published only with the maker\u2019s permission, and members can withdraw it at any time.',
    }),
  ],
  articles: [
    {
      title: 'Member Story: The Table That Taught Joinery',
      slug: 'the-table-that-taught-joinery',
      canonicalPath: '/articles/the-table-that-taught-joinery',
      summary:
        'Ruth came to build one table. She stayed to teach the class she wishes she had taken.',
      body: 'Ruth joined the Guild to build a dining table, because the one she wanted cost more than her car. The workshop track paired her with Bea, and the table took four months of Tuesday nights — most of it learning why joints fail before hers could.\n\nThe table stands in her dining room. The more interesting artifact is what happened next: Ruth now co-teaches the beginner joinery series, and her first lesson is the mistake reel from her own build, projected large.\n\nThis is the Guild\u2019s whole theory in one member: access becomes skill, skill becomes teaching, and the bench gets smarter every season.',
      tags: ['member-stories', 'woodshop'],
      publishedAt: new Date(Date.now() - 86400000 * 4).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'How Tool Certification Works Here',
      slug: 'tool-certification',
      canonicalPath: '/articles/tool-certification',
      summary:
        'Why nobody — nobody — uses the lathe solo before certification, and how to get certified.',
      body: 'Certification is the Guild\u2019s least popular and most important institution. Before a member uses the sharp, hot, or spinning tools alone, they complete a supervised session and a practical check with a mentor.\n\nIt is not a hazing ritual and it is not about seniority — two of our mentors certified after members half their age, cheerfully. It is about the specific machine in this room: its quirks, its guards, its emergency stop, and the way it sounds when something is wrong.\n\nSessions run twice a month and are listed on the workshops page. Experienced makers certify fast; the check is competence, not coursework.',
      tags: ['safety', 'workshops'],
      publishedAt: new Date(Date.now() - 86400000 * 14).toISOString(),
      commentsPolicy: 'open',
    },
    {
      title: 'Open Bench Night: What Actually Happens',
      slug: 'open-bench-night',
      canonicalPath: '/articles/open-bench-night',
      summary:
        'Thursdays, the doors open to non-members. Repairs get diagnosed, projects get unstuck, nobody sells anything.',
      body: 'Every Thursday evening the Guild opens the benches to the neighborhood. People bring broken lamps, wobbly chairs, laptops with opinions, and projects stuck at the step the video made look easy.\n\nMentors diagnose and teach the repair where teaching is possible; where it is not, they say what a repair shop would charge and whether it is worth it. Nothing is sold. The coffee is the steward\u2019s, the opinions are free, and roughly one visitor in six comes back as a member — which is not the point, and also is.\n\nIf you are deciding whether the Guild is for you, do not take the tour. Come to open bench night with something broken.',
      tags: ['community', 'events'],
      publishedAt: new Date(Date.now() - 86400000 * 25).toISOString(),
      commentsPolicy: 'open',
    },
  ],
  templates: [
    {
      name: 'Guild Workshop Page Template',
      path: '__template__/workshop-page',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-workshop-hero',
          'publisher.hero',
          shell({
            title: 'Workshop title',
            body: 'What gets made, who leads it, and what a beginner needs before the first session.',
            media: lnk('/starter-assets/makersguild-bench.svg', 'A workbench'),
            emphasis: 'bold',
          }),
        ),
        blk(
          'tpl-workshop-steps',
          'publisher.steps',
          shell({
            title: 'How the track runs',
            step1Title: 'Apply',
            step1Text: 'Tell us your craft and what you want to make.',
            step2Title: 'Certify',
            step2Text: 'Supervised tool sessions before solo work.',
            step3Title: 'Build',
            step3Text: 'Bench time with a mentor in the room.',
          }),
        ),
      ],
    },
    {
      name: 'Guild Member Story Template',
      path: '__template__/member-story',
      surface: 'template',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'tpl-story-media',
          'publisher.hero-media',
          shell({
            title: 'Member story',
            body: 'Written with the member, published with their permission.',
            media: lnk('/starter-assets/makersguild-members.svg', 'A grid of member circles'),
            variant: 'split',
          }),
        ),
        blk(
          'tpl-story-body',
          'publisher.rich-content',
          shell({
            title: 'The story',
            body: 'What they came to make, what they learned, what they teach now.',
          }),
        ),
      ],
    },
  ],
  patterns: [
    {
      name: 'Pattern: Membership Tiers',
      path: '__pattern__/membership-tiers',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-tiers',
          'publisher.pricing-table',
          shell({
            title: 'Membership',
            body: 'Every tier includes open bench nights and the teaching trade: members teach what they learn.',
            tier1Name: 'Community',
            tier1Price: '$25',
            tier1Period: '/month',
            tier1Features:
              'Open bench nights\nMember forums & project walls\nTool library borrowing',
            tier2Name: 'Workshop',
            tier2Price: '$60',
            tier2Period: '/month',
            tier2Features:
              'Everything in Community\nBench access during open hours\nWorkshop track eligibility\nTool certification included',
            tier2Featured: true,
            tier2Cta: lnk('/join', 'Apply for workshop track'),
            tier3Name: 'Bench Holder',
            tier3Price: '$110',
            tier3Period: '/month',
            tier3Features:
              'Everything in Workshop\nA dedicated bench & storage\n24/7 access after certification\nGuest passes, two a month',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Mentor Roster',
      path: '__pattern__/mentor-roster',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-mentors',
          'publisher.team',
          shell({
            title: 'Stewards & mentors',
            member1Name: 'Bea Fontaine',
            member1Role: 'Guild Steward — Woodshop',
            member1Bio: 'Cabinetmaker. Runs orientation and the sharp-tools certification.',
            member2Name: 'Kenji Mori',
            member2Role: 'Electronics Mentor',
            member2Bio: 'Runs soldering night and keeps the laser cutter honest.',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Pattern: Member Wall',
      path: '__pattern__/member-wall',
      surface: 'pattern',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'pat-wall',
          'publisher.hero-media',
          shell({
            title: 'The member wall',
            body: 'Members who opt in appear in the directory — the Guild\u2019s wall of who knows what.',
            media: lnk('/starter-assets/makersguild-members.svg', 'A grid of member circles'),
            link: lnk('/members', 'Browse the member directory'),
            variant: 'split',
          }),
        ),
      ],
    },
  ],
  globals: kitGlobals({
    slug: 'makersguild',
    brand: 'The Makers Guild',
    tagline: 'A shared workshop.',
    announcement: {
      message: 'Open bench night is every Thursday — bring something broken.',
      ctaLabel: 'What happens there',
      href: '/articles/open-bench-night',
    },
    nav: [
      { label: 'Membership', href: '/membership' },
      { label: 'Workshops', href: '/workshops' },
      { label: 'Stories', href: '/articles' },
      { label: 'About', href: '/about' },
    ],
    cta: {
      title: 'Make something this month',
      body: 'Membership starts with a tour or an open bench night.',
      href: '/join',
      label: 'Join the Guild',
    },
    footerColumns: [
      {
        title: 'Guild',
        items: [
          { label: 'Membership', href: '/membership' },
          { label: 'Workshops', href: '/workshops' },
          { label: 'Join', href: '/join' },
        ],
      },
      {
        title: 'Community',
        items: [
          { label: 'About', href: '/about' },
          { label: 'Member stories', href: '/articles' },
          { label: 'Code of conduct', href: '/disclosure' },
        ],
      },
    ],
    legalText: '© The Makers Guild. Members own their projects.',
  }),
  layouts: [
    {
      name: 'Makers Guild Home',
      path: '/',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'home-hero',
          'publisher.hero',
          shell({
            title: 'A shared workshop, and the people who teach in it.',
            body: 'The Makers Guild gives members the tools too big to own — and the mentors too good to hire. Join for the benches; stay because teaching what you learned turns out to be the best part.',
            link: lnk('/membership', 'See membership'),
            media: lnk('/starter-assets/makersguild-hero.svg', 'Interlocking circles'),
            spacing: 'relaxed',
            emphasis: 'bold',
          }),
        ),
        blk(
          'home-tiers',
          'publisher.pricing-table',
          shell({
            title: 'Membership',
            body: 'Three ways in. Every tier includes the teaching trade.',
            tier1Name: 'Community',
            tier1Price: '$25',
            tier1Period: '/month',
            tier1Features:
              'Open bench nights\nMember forums & project walls\nTool library borrowing',
            tier2Name: 'Workshop',
            tier2Price: '$60',
            tier2Period: '/month',
            tier2Features:
              'Everything in Community\nBench access during open hours\nWorkshop track eligibility\nTool certification included',
            tier2Featured: true,
            tier2Cta: lnk('/join', 'Apply for workshop track'),
            tier3Name: 'Bench Holder',
            tier3Price: '$110',
            tier3Period: '/month',
            tier3Features:
              'Everything in Workshop\nA dedicated bench & storage\n24/7 access after certification\nGuest passes, two a month',
          }),
        ),
        blk(
          'home-story',
          'publisher.hero-media',
          shell({
            title: 'Member story: the table that taught joinery',
            body: 'Ruth came to build one table. She stayed to teach the class she wishes she had taken.',
            media: lnk('/starter-assets/makersguild-bench.svg', 'A workbench'),
            link: lnk('/articles/the-table-that-taught-joinery', 'Read Ruth\u2019s story'),
            variant: 'split',
            background: 'surface',
          }),
        ),
        blk(
          'home-open-bench',
          'publisher.cta',
          shell({
            title: 'Not sure yet? Come Thursday.',
            body: 'Open bench night: bring something broken, meet the mentors, decide after.',
            link: lnk('/articles/open-bench-night', 'What happens at open bench night'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Makers Guild Membership',
      path: '/membership',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'membership-hero',
          'publisher.hero',
          shell({
            title: 'Membership',
            body: 'Membership is per-person, month to month, and cancellable without a retention maze. The tiers differ in bench access, not in belonging.',
            media: lnk('/starter-assets/makersguild-members.svg', 'A grid of member circles'),
          }),
        ),
        blk(
          'membership-tiers',
          'publisher.pricing-table',
          shell({
            title: 'The tiers',
            tier1Name: 'Community',
            tier1Price: '$25',
            tier1Period: '/month',
            tier1Features:
              'Open bench nights\nMember forums & project walls\nTool library borrowing',
            tier2Name: 'Workshop',
            tier2Price: '$60',
            tier2Period: '/month',
            tier2Features:
              'Everything in Community\nBench access during open hours\nWorkshop track eligibility\nTool certification included',
            tier2Featured: true,
            tier2Cta: lnk('/join', 'Apply for workshop track'),
            tier3Name: 'Bench Holder',
            tier3Price: '$110',
            tier3Period: '/month',
            tier3Features:
              'Everything in Workshop\nA dedicated bench & storage\n24/7 access after certification\nGuest passes, two a month',
            width: 'standard',
          }),
        ),
        blk(
          'membership-conduct',
          'publisher.callout',
          shell({
            title: 'Read the code before you join',
            body: 'Safety certification, shared-tool care, and a conduct code that is enforced, not decorative. It is published on this site in full.',
            tone: 'info',
            width: 'standard',
          }),
        ),
      ],
    },
    {
      name: 'Makers Guild Workshops',
      path: '/workshops',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'workshops-hero',
          'publisher.hero',
          shell({
            title: 'Workshops',
            body: 'Tracks led by members, for members. Each track ends with a finished piece and a new teacher in training.',
            media: lnk('/starter-assets/makersguild-bench.svg', 'A workbench'),
          }),
        ),
        blk(
          'workshops-list',
          'publisher.service-list',
          shell({
            title: 'Current tracks',
            service1Name: 'Beginner joinery',
            service1Description:
              'Six Tuesday nights. One table, every joint that matters, mistakes projected large.',
            service1Price: 'Workshop tier',
            service2Name: 'Soldering & circuits',
            service2Description: 'Four sessions from first joint to a working board you designed.',
            service2Price: 'Workshop tier',
            service3Name: 'Textile studio',
            service3Description:
              'Looms, machines, and mending — including the famous repair circle.',
            service3Price: 'Workshop tier',
          }),
        ),
        blk(
          'workshops-apply',
          'publisher.cta',
          shell({
            title: 'Tracks fill from the application list',
            body: 'Apply once; we match you to the next cohort in your craft.',
            link: lnk('/join', 'Apply for the workshop track'),
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: 'Makers Guild Join',
      path: '/join',
      surface: 'page',
      slot: 'main',
      status: 'published',
      blocks: [
        blk(
          'join-hero',
          'publisher.hero',
          shell({
            title: 'Join the Guild',
            body: 'Community membership starts right away through the member signup. The workshop track starts with this application, so a mentor can match you to the right cohort.',
            alignment: 'center',
            width: 'standard',
          }),
        ),
        formBlk('join-form', applicationForm, { width: 'standard' }),
        blk(
          'join-members-link',
          'publisher.cta',
          shell({
            title: 'Already a member?',
            body: 'The member directory lists everyone who opted in — find your mentor, your bench neighbor, your sourdough rival.',
            link: lnk('/members', 'Browse the member directory'),
            variant: 'contained',
            width: 'standard',
          }),
        ),
      ],
    },
    notFoundLayout({
      brand: 'The Makers Guild',
      voice:
        'That page is not on any bench we know — it does not exist on this site. Head back to the homepage; the workshops and membership pages are linked there.',
    }),
  ],
  forms: [applicationForm],
}
