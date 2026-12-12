import { componentRegistry, type LayoutBlock } from '../../public/page-builder'
import type {
  StarterFormDef,
  StarterLayoutDef,
  StarterMediaDef,
  StarterPageDef,
} from '../contracts'

/**
 * Shared construction helpers for the PX-13 flagship catalog kits.
 *
 * These helpers exist so each kit file reads as art direction and
 * content, not plumbing. They only assemble the shapes the starter
 * pipeline already honors:
 *
 * - Block `link` / `media` props bind BY HREF at install time, so
 *   every href used in a kit block must name a built-in route, one of
 *   the kit's own pages/articles/products, or one of its media asset
 *   paths — the installer throws on anything else.
 * - Block `form` props bind by the `starter-form:<ref>` id once the
 *   kit's declared forms are provisioned.
 * - Global regions are the PX-07/PX-09 navigation and announcement
 *   blocks, not placeholder text: header-nav, announcement-bar,
 *   cta, footer-nav.
 */

type Props = Record<string, unknown>

/** The common shell props every kit block carries, overridable per block. */
export const shell = (props: Props = {}): Props => ({
  alignment: 'left',
  spacing: 'normal',
  width: 'wide',
  background: 'canvas',
  emphasis: 'normal',
  variant: 'default',
  ...props,
})

/**
 * Assemble a block, keeping only the props the component actually
 * declares. The page-layout write path validates props strictly
 * (every key must be a declared field), and components differ in
 * which shell props they take — some have no `variant`, some no
 * `body`. Filtering here keeps every kit block installable by
 * construction; a prop a component cannot render is dropped at
 * authoring time rather than failing the install at runtime.
 */
export const blk = (id: string, component: string, props: Props): LayoutBlock => {
  const fields = componentRegistry[component]?.fields ?? {}
  const filtered = Object.fromEntries(
    Object.entries(props).filter(([key]) => Object.hasOwn(fields, key)),
  )
  return { id, component, componentVersion: 1, props: filtered } as LayoutBlock
}

export const lnk = (href: string, label: string) => ({ href, label })

/** A publisher.form block bound to one of the kit's declared forms. */
export const formBlk = (id: string, form: StarterFormDef, props: Props = {}): LayoutBlock => {
  // publisher.form declares no named variants — a variant prop would
  // be a preflight blocker (variant-undeclared), so the shell's
  // default variant is stripped for form blocks.
  const { variant: _variant, ...rest } = shell({
    title: form.title,
    form: { id: `starter-form:${form.ref}`, label: form.title },
    ...props,
  })
  return blk(id, 'publisher.form', rest)
}

export const mediaDef = (input: {
  id: string
  title: string
  filename: string
  kind?: StarterMediaDef['kind']
  altText: string
  description: string
  width?: number
  height?: number
}): StarterMediaDef => {
  const width = input.width ?? 1200
  const height = input.height ?? 800
  return {
    id: input.id,
    title: input.title,
    originalFilename: input.filename,
    mimeType: 'image/svg+xml',
    kind: input.kind ?? 'image',
    altText: input.altText,
    description: input.description,
    creatorCredit: 'Renegade CMS Starter Kit',
    licenseType: 'owned',
    governanceEnabled: true,
    localAssetPath: `/starter-assets/${input.filename}`,
    width,
    height,
    aspectRatio: Number((width / height).toFixed(4)),
  }
}

export type KitGlobalsInput = {
  /** Short suffix making global block ids unique per kit. */
  slug: string
  brand: string
  tagline: string
  announcement: { message: string; ctaLabel: string; href: string }
  nav: Array<{ label: string; href: string }>
  cta: { title: string; body: string; href: string; label: string }
  footerColumns: Array<{ title: string; items: Array<{ label: string; href: string }> }>
  legalText: string
}

/** The four global regions every kit ships, built from real nav blocks. */
export const kitGlobals = (input: KitGlobalsInput): StarterLayoutDef[] => {
  const navProps: Props = { brandLink: lnk('/', input.brand) }
  input.nav.slice(0, 5).forEach((item, index) => {
    navProps[`item${index + 1}Link`] = lnk(item.href, item.label)
  })
  navProps.ctaLink = lnk(input.cta.href, input.cta.label)

  const footerProps: Props = { title: input.brand, legalText: input.legalText }
  input.footerColumns.slice(0, 3).forEach((column, columnIndex) => {
    footerProps[`col${columnIndex + 1}Title`] = column.title
    column.items.slice(0, 4).forEach((item, itemIndex) => {
      footerProps[`col${columnIndex + 1}Item${itemIndex + 1}Link`] = lnk(item.href, item.label)
    })
  })
  footerProps.privacyLink = lnk('/privacy', 'Privacy')
  footerProps.termsLink = lnk('/terms', 'Terms')

  return [
    {
      name: `${input.brand} Global Announcement`,
      path: '__global__/announcement',
      surface: 'global',
      slot: 'announcement',
      status: 'published',
      blocks: [
        blk(
          `global-announcement-${input.slug}`,
          'publisher.announcement-bar',
          shell({
            title: '',
            message: input.announcement.message,
            ctaLabel: input.announcement.ctaLabel,
            link: lnk(input.announcement.href, input.announcement.ctaLabel),
            alignment: 'center',
            spacing: 'compact',
            width: 'full',
            background: 'brand',
          }),
        ),
      ],
    },
    {
      name: `${input.brand} Global Header`,
      path: '__global__/header',
      surface: 'global',
      slot: 'header',
      status: 'published',
      blocks: [
        blk(
          `global-header-${input.slug}`,
          'publisher.header-nav',
          shell({ ...navProps, sticky: 'sticky', width: 'full' }),
        ),
      ],
    },
    {
      name: `${input.brand} Global CTA`,
      path: '__global__/cta',
      surface: 'global',
      slot: 'cta',
      status: 'published',
      blocks: [
        blk(
          `global-cta-${input.slug}`,
          'publisher.cta',
          shell({
            title: input.cta.title,
            body: input.cta.body,
            link: lnk(input.cta.href, input.cta.label),
            alignment: 'center',
            spacing: 'normal',
            width: 'wide',
            background: 'brand',
            emphasis: 'bold',
            variant: 'contained',
          }),
        ),
      ],
    },
    {
      name: `${input.brand} Global Footer`,
      path: '__global__/footer',
      surface: 'global',
      slot: 'footer',
      status: 'published',
      blocks: [
        blk(
          `global-footer-${input.slug}`,
          'publisher.footer-nav',
          shell({ ...footerProps, spacing: 'compact', width: 'wide', background: 'surface' }),
        ),
      ],
    },
  ]
}

/**
 * The kit's branded 404. The public not-found boundary renders the
 * site's published layout at this reserved path when one exists
 * (SITE-01 error-pages ruling), so this layout IS the kit's error
 * page — owner-editable like every other page it ships.
 */
export const notFoundLayout = (input: {
  brand: string
  voice: string
  homeLabel?: string
}): StarterLayoutDef => ({
  name: `${input.brand} — Page Not Found`,
  path: '/404',
  surface: 'page',
  slot: 'main',
  status: 'published',
  blocks: [
    blk(
      'not-found-hero',
      'publisher.hero',
      shell({
        title: 'This page wandered off.',
        body: input.voice,
        link: lnk('/', input.homeLabel ?? 'Back to the homepage'),
        alignment: 'center',
        spacing: 'relaxed',
        width: 'standard',
        emphasis: 'bold',
      }),
    ),
    blk(
      'not-found-search',
      'publisher.cta',
      shell({
        title: 'Looking for something specific?',
        body: 'Try the site search, or use the navigation above — everything we publish lives there.',
        link: lnk('/search', 'Search this site'),
        alignment: 'center',
        width: 'standard',
        variant: 'contained',
      }),
    ),
  ],
})

/**
 * Privacy + terms content pages. Starters ship these as honest
 * starting-point guidance in the kit's own name — the site owner
 * reviews and replaces them with their real policies before launch;
 * the copy says exactly that, in the page, where the owner reads it.
 */
export const legalPages = (input: {
  brand: string
  contactEmail: string
  note: string
}): StarterPageDef[] => [
  {
    title: 'Privacy Policy',
    slug: 'privacy',
    canonicalPath: '/privacy',
    summary: `How ${input.brand} handles the information visitors share with us.`,
    status: 'published',
    body: [
      `${input.brand} collects only the information a visitor chooses to send us — for example, the name, email address, and message on a contact or request form — and uses it only to respond to that request and to run this site.`,
      'We do not sell personal information, and we do not embed third-party advertising trackers on this site. Form submissions are stored with the site so the team can follow up; a visitor can ask us to delete their submission at any time by writing to ' +
        input.contactEmail +
        '.',
      input.note,
      'This page is the starter template the site shipped with. The site owner reviews and replaces it with their actual policy before launch.',
    ].join('\n\n'),
  },
  {
    title: 'Terms of Service',
    slug: 'terms',
    canonicalPath: '/terms',
    summary: `The terms that govern use of the ${input.brand} site.`,
    status: 'published',
    body: [
      `By using this site, a visitor agrees to use it lawfully and as intended. The content here describes ${input.brand}'s work as of the date it was published; details such as pricing, availability, and scheduling are confirmed directly with us before any agreement is made.`,
      'Nothing on this site creates a contract, a booking, or a professional relationship on its own. Where a service is arranged, the written agreement for that service governs.',
      input.note,
      'This page is the starter template the site shipped with. The site owner reviews and replaces it with their actual terms before launch.',
    ].join('\n\n'),
  },
]
