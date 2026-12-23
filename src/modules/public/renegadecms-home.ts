import type { LayoutBlock, PageLayout, ReferenceValue } from './page-builder'

/**
 * renegadecms.com — the product's own site, built in Renegade itself
 * (WEBSITES-01 dogfood slice). This module is the site's content as
 * data: the homepage is a portable page-layout document composed only
 * of shipped starter components, so the exact record the seed script
 * writes can be validated and rendered in tests with no database.
 *
 * Copy rules (Matthew's register): plain words, no policy-speak,
 * renting vs. owning (never anchored on another product's name),
 * "someone with ideas and not much else" can start, premium standard.
 * Prices are the filed whole-dollar ladder: Pages $8/mo funnel head,
 * the whole thing $14/mo, the open core free to run.
 */

export const RENEGADECMS_SITE_SLUG = 'renegadecms'
export const RENEGADECMS_ORIGIN = 'https://renegadecms.com'
export const RENEGADECMS_SITE_NAME = 'Renegade CMS'
export const RENEGADECMS_DEFAULT_TITLE =
  'Renegade CMS — Your content. Your audience. Your business. Yours.'
export const RENEGADECMS_DEFAULT_DESCRIPTION =
  'Renegade is a Content Creator Operating System: one home for your content, your audience, and the business around both — on ground you own.'

/** Primary navigation = the site map's top level (see the WEBSITES-01
 * pass file for the full map and each page's status). */
export const RENEGADECMS_NAVIGATION: Array<{ label: string; href: string }> = [
  { label: 'Features', href: '/features' },
  { label: 'Pages', href: '/pages' },
  { label: 'Podcasting', href: '/podcasting' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'About', href: '/about' },
  { label: 'Contact', href: '/contact' },
]

const ref = (siteId: string, id: string, label: string, href: string): ReferenceValue => ({
  id,
  siteId,
  label,
  href,
})

/**
 * The homepage blocks, in order. Every link is a site-scoped chooser
 * reference (the layout validator requires the reference shape); the
 * reference ids are stable authoring ids for the seeded record.
 */
export function buildRenegadeHomepageBlocks(siteId: string): LayoutBlock[] {
  return [
    {
      id: 'home-hero',
      component: 'publisher.hero',
      componentVersion: 1,
      props: {
        title: 'Your content. Your audience. Your business. Yours.',
        headingLevel: 'h1',
        alignment: 'center',
        spacing: 'relaxed',
        width: 'standard',
        background: 'canvas',
        emphasis: 'bold',
        body: 'Renegade is a Content Creator Operating System: one home for your content, your audience, and the business around both. Publish, podcast, sell, and build your community on ground you own — your content, your database, your keys, your hosting.',
        link: ref(siteId, 'home-hero-start', 'Start with Pages — $8 a month', '/pages'),
        variant: 'default',
      },
    },
    {
      id: 'home-features',
      component: 'publisher.feature-grid',
      componentVersion: 1,
      props: {
        title: 'Everything a creator runs on, in one place',
        headingLevel: 'h2',
        alignment: 'left',
        spacing: 'normal',
        width: 'wide',
        background: 'surface',
        emphasis: 'normal',
        variant: 'default',
        feature1Title: 'Run your content',
        feature1Text:
          'Posts, pages, video, and a visual builder that works from your phone. If you can write it, you can publish it.',
        feature1Icon: 'spark',
        feature2Title: 'Own your audience',
        feature2Text:
          "Members, newsletters, and a community that lives on your site — not in somebody else's feed.",
        feature2Icon: 'users',
        feature3Title: 'Sell without a landlord',
        feature3Text:
          'Memberships, products, and payments through your own keys. Renegade never sits between you and your money.',
        feature3Icon: 'check',
        feature4Title: 'Podcasting, built in',
        feature4Text:
          'A full podcast desk — hosting, feeds, and players on your own domain. One capability among many, done properly.',
        feature4Icon: 'play',
        feature5Title: 'Social, without the apps',
        feature5Text:
          "Write once at home. Renegade posts out to the networks and listens for your mentions, so you don't have to live in their apps.",
        feature5Icon: 'calendar',
        feature6Title: 'Start where you are',
        feature6Text:
          'Someone with ideas and not much else can start here — and the same system holds up when it turns premium.',
        feature6Icon: 'leaf',
      },
    },
    {
      id: 'home-owning',
      component: 'publisher.comparison-table',
      componentVersion: 1,
      props: {
        title: 'Renting vs. owning',
        headingLevel: 'h2',
        alignment: 'left',
        spacing: 'normal',
        width: 'wide',
        background: 'canvas',
        emphasis: 'normal',
        variant: 'default',
        rowHeader: 'The ground under your work',
        column1Header: 'Renting',
        column2Header: 'Owning with Renegade',
        row1Label: 'Your content',
        row1Value1: 'Lives on their servers, under their rules',
        row1Value2: 'Lives in your database, on your hosting',
        row2Label: 'Your audience',
        row2Value1: 'Borrowed from an algorithm',
        row2Value2: 'Yours — members and email addresses you keep',
        row3Label: 'Your money',
        row3Value1: 'Their cut, their payout schedule',
        row3Value2: 'Your payment keys, your terms',
        row4Label: 'If the rules change',
        row4Value1: 'You adapt, or you leave with nothing',
        row4Value2: 'Nothing changes unless you change it',
        row5Label: 'Moving out',
        row5Value1: 'Export scraps and lose the rest',
        row5Value2: 'Pack up the whole install and move it — nothing held back',
      },
    },
    {
      id: 'home-phone',
      component: 'publisher.rich-content',
      componentVersion: 1,
      props: {
        title: 'Run it from your phone',
        headingLevel: 'h2',
        alignment: 'left',
        spacing: 'normal',
        width: 'standard',
        background: 'muted',
        emphasis: 'normal',
        variant: 'default',
        body: "The admin was built for a phone first, because that's the computer you actually have on you. Write the post, check the numbers, answer your people, schedule the week — from the couch, the counter, or the bus. If a job needs a desk and a mouse, that's a bug, and we file it like one.",
      },
    },
    {
      id: 'home-pricing',
      component: 'publisher.pricing-table',
      componentVersion: 1,
      props: {
        title: 'Start free. Pay when it pays you.',
        headingLevel: 'h2',
        alignment: 'left',
        spacing: 'normal',
        width: 'wide',
        background: 'canvas',
        emphasis: 'normal',
        variant: 'default',
        tier1Name: 'Self-hosted',
        tier1Price: '$0',
        tier1Period: 'forever',
        tier1Features: 'The full open core\nYour hosting, your keys\nFree to run, always',
        tier1Cta: ref(siteId, 'home-pricing-features', "See what's inside", '/features'),
        tier2Name: 'Pages',
        tier2Price: '$8',
        tier2Period: 'per month',
        tier2Features:
          'Your site, hosted and handled\nA real home for your content\nFree trial, no card to start',
        tier2Cta: ref(siteId, 'home-pricing-pages', 'Start with Pages', '/pages'),
        tier2Featured: true,
        tier3Name: 'The whole thing',
        tier3Price: '$14',
        tier3Period: 'per month',
        tier3Features:
          'Pages plus the full social toolkit\nScheduling, inbox, and listening\nEverything talking to everything else',
        tier3Cta: ref(siteId, 'home-pricing-full', 'See full pricing', '/pricing'),
      },
    },
    {
      id: 'home-steps',
      component: 'publisher.steps',
      componentVersion: 1,
      props: {
        title: 'Yours, all the way down',
        headingLevel: 'h2',
        alignment: 'left',
        spacing: 'normal',
        width: 'standard',
        background: 'surface',
        emphasis: 'normal',
        variant: 'default',
        step1Title: 'Start with an idea',
        step1Text:
          "You don't need to be technical. Start with Pages, or install the free core — either way, the ground is yours from day one.",
        step2Title: 'Grow on your own ground',
        step2Text:
          'Content, audience, income, community — every piece lands in your database, under your domain.',
        step3Title: 'Pack up and move, anytime',
        step3Text:
          'A full install exports and restores somewhere else, with nothing silently left behind. No host gets to become load-bearing. Leaving is a feature, so staying is a choice.',
      },
    },
    {
      id: 'home-faq',
      component: 'publisher.faq',
      componentVersion: 1,
      props: {
        title: 'Straight answers',
        headingLevel: 'h2',
        alignment: 'left',
        spacing: 'normal',
        width: 'standard',
        background: 'canvas',
        emphasis: 'normal',
        variant: 'default',
        openFirst: true,
        question1: 'Do I need to know how to code?',
        answer1:
          'No. Renegade is built for someone with ideas and not much else. If you can use a phone, you can run your site.',
        question2: 'What do I actually own?',
        answer2:
          'Your content, your database, your audience records, your domain, and your payment keys. Renegade is the tool; the operation is yours.',
        question3: 'Can I leave?',
        answer3:
          "Yes — that's the point. Export the whole install and restore it somewhere else. We keep people by being good, not by making leaving painful.",
        question4: 'Is this a podcast thing?',
        answer4:
          "Podcasting is built in, and it's good — but it's one capability. Renegade is the operating system for a creator's whole content, audience, and business.",
        question5: 'What does it cost to start?',
        answer5:
          'Nothing. The core is free and open to run yourself. Pages starts at $8 a month when you want hosting handled — whole-dollar prices, no games.',
      },
    },
    {
      id: 'home-cta',
      component: 'publisher.cta',
      componentVersion: 1,
      props: {
        title: 'Start with an idea. Keep what you build.',
        headingLevel: 'h2',
        alignment: 'center',
        spacing: 'relaxed',
        width: 'standard',
        background: 'brand',
        emphasis: 'bold',
        body: 'Free to start. Yours to keep. When it starts paying you, it can start paying for itself.',
        link: ref(siteId, 'home-cta-start', 'Start with Pages — $8 a month', '/pages'),
        variant: 'default',
      },
    },
  ]
}

/** The homepage as a complete portable layout document (path '/'). */
export function buildRenegadeHomepageLayout(siteId: string): PageLayout {
  return {
    version: 1,
    id: 'renegadecms-home',
    siteId,
    name: 'Renegade CMS — Home',
    path: '/',
    status: 'published',
    themeId: 'neutral-starter',
    surface: 'page',
    slot: 'main',
    blocks: buildRenegadeHomepageBlocks(siteId),
    unknownBlocks: [],
    revision: 1,
  }
}
