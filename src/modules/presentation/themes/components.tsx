import type { ReactNode } from 'react'
import Link from 'next/link'
import { LiveProductShowcase } from '../../commerce/LiveProductShowcase'
import {
  CommerceBuyButtonBlock,
  CommerceCartIndicatorBlock,
  CommerceCollectionGridBlock,
  CommerceDonationCardBlock,
  CommerceFeaturedProductBlock,
  CommerceMembershipCardBlock,
  CommerceProductCardBlock,
  CommerceProductGridBlock,
} from '../../commerce/CommerceBlocks'
import type { ComponentDefinition, LayoutBlock, PresentationField } from '../../public/page-builder'
import { ResponsiveMedia } from '../../media/responsive'
import { creditLink, type ImportedImageCredit } from '../image-credit'
import { VideoPlayer } from '../../media/VideoPlayer'
import { PodcastPlayer } from '../../media/PodcastPlayer'
import type { FormField } from '../../audience/contracts'
import type {
  HydratedEmbed,
  HydratedFormDefinition,
  HydratedGalleryItem,
  HydratedAudio,
  HydratedPlaylist,
  HydratedPortfolioEntry,
  HydratedProductSlide,
  HydratedQueryItem,
  HydratedVideo,
} from '../contracts'
import { KIT_ICON_NAMES, KitIcon, isKitIconName } from '../icons'
import { ExtensionContributionBlock } from '../../extensions/ExtensionView'
import { NewsletterCapture } from '../NewsletterCapture'
import { AnnouncementBar } from '../AnnouncementBar'
import { EmbeddedForm } from '../EmbeddedForm'
import { NavCurrentScope, NavMenu, type NavMenuItem } from '../NavMenu'
import { StickyBarDismiss } from '../StickyBar'
import { Accordion } from '../Accordion'
import { BeforeAfter } from '../BeforeAfter'
import { Carousel } from '../Carousel'
import { QueryFilter } from '../QueryFilter'
import { EmbedFacade } from '../EmbedFacade'
import { HeroMedia } from '../HeroMedia'
import { MediaLightbox } from '../MediaLightbox'
import { MotionReveal } from '../MotionReveal'
import { PlaylistPlayer } from '../PlaylistPlayer'
import { Tabs } from '../Tabs'
import { publicDirectionsUrl } from '../directions'
import { MapConsentFacade } from '../../location/MapConsentFacade'

/** Human label for an approved embed provider id (PX-05 consent
 * facade). The media policy currently approves YouTube only; the
 * fallback keeps an honest generic name if that ever widens. */
const providerLabelFor = (provider: string | undefined): string =>
  provider === 'youtube' ? 'YouTube' : 'the video host'

const text = (props: Record<string, unknown>, key: string, fallback: string) =>
  typeof props[key] === 'string' && props[key].trim() ? String(props[key]) : fallback

type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4'

/**
 * Resolve the declared `headingLevel` field to a heading tag, falling back
 * to the component's shipped default when the prop is unset or invalid.
 * Every component that spreads `common` declares this field, so every such
 * component must render through this helper (RC4-14 fix: four bespoke
 * components and the composition shell previously ignored the prop).
 */
const headingTag = (props: Record<string, unknown>, fallback: HeadingTag): HeadingTag => {
  const level = text(props, 'headingLevel', fallback)
  return (['h1', 'h2', 'h3', 'h4'].includes(level) ? level : fallback) as HeadingTag
}

const common = {
  title: { type: 'text', label: 'Heading', maxLength: 160 },
  headingLevel: { type: 'select', label: 'Heading level', options: ['h1', 'h2', 'h3', 'h4'] },
  alignment: { type: 'alignment', label: 'Alignment', options: ['left', 'center', 'right'] },
  spacing: { type: 'token', label: 'Theme spacing', options: ['compact', 'normal', 'relaxed'] },
  width: { type: 'select', label: 'Section width', options: ['standard', 'wide', 'full'] },
  background: {
    type: 'token',
    label: 'Background token',
    options: ['canvas', 'surface', 'muted', 'brand', 'accent'],
  },
  emphasis: { type: 'select', label: 'Visual emphasis', options: ['subtle', 'normal', 'bold'] },
} satisfies Record<string, PresentationField>

const simple = (
  id: string,
  label: string,
  category: string,
  fields: Record<string, PresentationField>,
): ComponentDefinition => {
  // Revision R1: a component that declares the shared `variant` select
  // field declares those option names as its named variants — the
  // declaration layer packages approve from (validatePackage). The
  // selection mechanism itself is unchanged (the typed prop).
  const variantField = fields.variant
  const declaredVariants =
    variantField &&
    (variantField.type === 'select' ||
      variantField.type === 'token' ||
      variantField.type === 'alignment')
      ? [...variantField.options]
      : undefined
  return {
    id,
    version: 1,
    label,
    category,
    permissions: ['layout:edit'],
    capabilities: [],
    variants: declaredVariants,
    fields,
    validate: () => [],
    render: (props) => {
      const level = text(props, 'headingLevel', id === 'publisher.hero' ? 'h1' : 'h2')
      const Heading = (['h1', 'h2', 'h3', 'h4'].includes(level) ? level : 'h2') as
        | 'h1'
        | 'h2'
        | 'h3'
        | 'h4'
      return (
        <section
          data-block={label}
          data-align={text(props, 'alignment', 'left')}
          data-spacing={text(props, 'spacing', 'normal')}
          data-width={text(props, 'width', 'standard')}
          data-bg={text(props, 'background', 'canvas')}
          data-emphasis={text(props, 'emphasis', 'normal')}
          data-variant={text(props, 'variant', 'default')}
        >
          <Heading>{text(props, 'title', label)}</Heading>
          {Array.isArray(props.queryResults) ? (
            <ul>
              {(props.queryResults as Array<{ id: string; title: string; href: string }>).map(
                (item) => (
                  <li key={item.id}>
                    <a href={item.href}>{item.title}</a>
                  </li>
                ),
              )}
            </ul>
          ) : null}
          {typeof props.body === 'string' ? <p>{props.body}</p> : null}
          {id === 'publisher.navigation' ? (
            <nav aria-label={text(props, 'title', 'Page navigation')}>
              {['link', 'secondaryLink', 'tertiaryLink'].map((name) => {
                const target = props[name] as { href?: string; label?: string } | undefined
                return target ? (
                  <a key={name} href={target.href}>
                    {target.label}
                  </a>
                ) : null
              })}
            </nav>
          ) : props.link && typeof props.link === 'object' ? (
            <Link
              className={
                id === 'publisher.cta' || id === 'publisher.hero'
                  ? 'btn btn-primary inline-block mt-4'
                  : 'btn btn-secondary inline-block mt-4'
              }
              href={String((props.link as { href?: string }).href ?? '/')}
            >
              {String((props.link as { label?: string }).label ?? 'Learn more')}
            </Link>
          ) : null}
          {typeof props.imageUnavailable === 'string' ? (
            <p data-image-unavailable>{props.imageUnavailable}</p>
          ) : props.media && typeof props.media === 'object' ? (
            (() => {
              const href = String((props.media as { href?: string }).href ?? '')
              const label = String((props.media as { label?: string }).label ?? '')
              const mediaMatch = href.match(/\/media\/([a-f0-9-]+)/i)
              const mediaId = mediaMatch ? mediaMatch[1] : null
              const namedVariant = id === 'publisher.hero' ? 'hero' : 'inline'
              const isPriority = id === 'publisher.hero'

              if (mediaId) {
                const credit = props.importedImageCredit as ImportedImageCredit | undefined
                const dimensions = props.hydratedImageDimensions as
                  | { id: string; width: number; height: number }
                  | undefined
                const image = (
                  <ResponsiveMedia
                    media={{
                      id: mediaId,
                      altText: credit?.altText ?? label,
                      ...(dimensions?.id === mediaId
                        ? { width: dimensions.width, height: dimensions.height }
                        : {}),
                    }}
                    variant={namedVariant}
                    priority={isPriority}
                    className="max-w-full h-auto rounded-lg"
                  />
                )
                if (!credit?.license) return image
                const sourceUrl = creditLink(credit.sourceUrl)
                const licenseUrl = creditLink(credit.licenseUrl)
                return (
                  <figure>
                    {image}
                    <figcaption data-imported-image-credit className="mt-2 text-sm">
                      {sourceUrl ? (
                        <a href={sourceUrl}>{credit.title || 'Image source'}</a>
                      ) : (
                        credit.title || 'Image'
                      )}
                      {credit.creator ? <> by {credit.creator}</> : null}
                      {' · '}
                      {licenseUrl ? <a href={licenseUrl}>{credit.license}</a> : credit.license}
                    </figcaption>
                  </figure>
                )
              }

              return (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={href}
                  alt={label}
                  className="max-w-full h-auto rounded-lg"
                  loading={isPriority ? 'eager' : 'lazy'}
                />
              )
            })()
          ) : null}
        </section>
      )
    },
    fallback: (block) => (
      <section data-unavailable-component={block.component}>This section is unavailable.</section>
    ),
  }
}

const media: PresentationField = { type: 'media', label: 'Media library selection' }
const link: PresentationField = { type: 'link', label: 'Internal destination' }
const body: PresentationField = { type: 'long-text', label: 'Text', maxLength: 4000 }
const query: PresentationField = { type: 'content-query', label: 'Content query' }
/** The shared layout-variant names (revision R1 declarations reuse this list). */
const layoutVariantNames = ['default', 'split', 'contained'] as const
const variant: PresentationField = {
  type: 'select',
  label: 'Layout variant',
  options: [...layoutVariantNames],
}

const featured: Array<[string, string, string, Record<string, PresentationField>]> = [
  ['publisher.hero', 'Hero', 'Introduction', { ...common, body, media, link, variant }],
  ['publisher.rich-content', 'Rich content', 'Content', { ...common, body, variant }],
  ['publisher.image', 'Image', 'Media', { ...common, media, variant }],
  ['publisher.feature-grid', 'Feature grid', 'Content', { ...common, body, query, variant }],
  [
    'publisher.navigation',
    'Navigation',
    'Navigation',
    {
      ...common,
      link,
      secondaryLink: { ...link, label: 'Second destination' },
      tertiaryLink: { ...link, label: 'Third destination' },
    },
  ],
  ['publisher.cta', 'Call to action', 'Actions', { ...common, body, link, variant }],
  ['publisher.article-list', 'Article list', 'Queries', { ...common, query, variant }],
]

const legacy: Array<[string, string, string]> = [
  ['publisher.editorial', 'Editorial article body', 'Content'],
  ['publisher.featured-article', 'Featured article', 'Content'],
  ['publisher.article-grid', 'Article grid', 'Queries'],
  ['publisher.profile-card', 'Profile card', 'People'],
  ['publisher.profile-grid', 'Profile grid', 'People'],
  ['publisher.profile-bio', 'Profile bio', 'People'],
  ['publisher.profile-status-and-links', 'Profile status and links', 'People'],
  ['publisher.friend-and-buddy-list', 'Friend and buddy list', 'Community'],
  ['publisher.personal-post-feed', 'Personal-post feed', 'Community'],
  ['publisher.portfolio-and-project', 'Portfolio and project', 'Media'],
  ['publisher.author-card', 'Author card', 'People'],
  ['publisher.author-grid', 'Author grid', 'People'],
  ['publisher.pull-quote', 'Pull quote', 'Content'],
  ['publisher.quote-card', 'Quote card', 'Content'],
  ['publisher.newsletter-cta', 'Newsletter CTA', 'Actions'],
  ['publisher.donation', 'Donation', 'Actions'],
  ['publisher.video', 'Video', 'Media'],
  ['publisher.audio', 'Audio', 'Media'],
  ['publisher.book-card', 'Book card', 'Media'],
  ['publisher.podcast-card', 'Podcast card', 'Media'],
  ['publisher.video-card', 'Video card', 'Media'],
  ['publisher.forum-activity', 'Forum activity', 'Community'],
  ['publisher.featured-discussion', 'Featured discussion', 'Community'],
  ['publisher.unanswered-and-solved-threads', 'Unanswered and solved threads', 'Community'],
  ['publisher.event-card', 'Event card', 'Events'],
  ['publisher.event-list', 'Event list', 'Events'],
  ['publisher.chart-and-stat', 'Chart and stat', 'Data'],
  ['publisher.comparison-table', 'Comparison table', 'Data'],
  ['publisher.faq', 'FAQ', 'Content'],
  ['publisher.source-and-evidence-box', 'Source and evidence box', 'Content'],
  ['publisher.team', 'Team', 'People'],
  ['publisher.contact-form-placeholder', 'Contact form placeholder', 'Actions'],
]

export const starterComponents: Record<string, ComponentDefinition> = Object.fromEntries([
  ...featured.map(([id, label, category, fields]) => [id, simple(id, label, category, fields)]),
  ...legacy.map(([id, label, category]) => [
    id,
    simple(id, label, category, { ...common, body, query, variant }),
  ]),
])

/**
 * Extension contribution (EXTENSION-PRO A07): the one core component
 * every theme carries for plugin UI. The block is a stable reference —
 * contribution ID, props version, and the operator's props as JSON —
 * never plugin code and never a rendered copy. The public pipeline
 * resolves the reference into a sanitized view tree before render
 * (hydrateExtensionContributions); the editor canvas shows the
 * labelled fallback representation instead. Validation accepts only
 * the three stored fields; the hydrated props (resolvedView,
 * resolution) are runtime-only and can never be saved into a layout,
 * because validateComponentProps rejects undeclared props at save.
 */
starterComponents['extension.contribution'] = {
  id: 'extension.contribution',
  version: 1,
  label: 'Extension contribution',
  category: 'Extensions',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    contributionId: { type: 'text', label: 'Contribution ID', maxLength: 128 },
    propsVersion: { type: 'number', label: 'Props version', min: 1 },
    valuesJson: { type: 'long-text', label: 'Contribution props (JSON)', maxLength: 10_000 },
  },
  validate: (props) => {
    const errors: string[] = []
    if (typeof props.contributionId !== 'string' || !props.contributionId)
      errors.push('contributionId must name a contribution')
    if (props.propsVersion !== undefined && typeof props.propsVersion !== 'number')
      errors.push('propsVersion must be a number')
    if (props.valuesJson !== undefined && typeof props.valuesJson !== 'string')
      errors.push('valuesJson must be JSON text')
    return errors
  },
  fallback: (block) => (
    <section data-unavailable-component={block.component}>This section is unavailable.</section>
  ),
  render: (props) => <ExtensionContributionBlock props={props} />,
}

const referenceLabel = (value: unknown): string =>
  value && typeof value === 'object' && typeof (value as { label?: unknown }).label === 'string'
    ? String((value as { label: string }).label)
    : ''

const compositionShell = (
  id: string,
  props: Record<string, unknown>,
  children: ReactNode,
): ReactNode => {
  const Heading = headingTag(props, 'h2')
  return (
    <section data-component={id} data-align={text(props, 'alignment', 'left')}>
      {typeof props.title === 'string' && props.title.trim() ? (
        <Heading>{props.title}</Heading>
      ) : null}
      {children}
    </section>
  )
}

/**
 * Image (SITE-04 CE-04 fix, CE04-01): the factory `simple` renderer
 * emits the block's stored media href blind, so a deleted asset left
 * a dead <img> on published pages. The composition resolver
 * (resolveImageBlock) now verifies the reference at hydration time;
 * when it reports the asset unavailable, the block renders the
 * explicit reason instead of the dead URL — the same degradation
 * contract as the gallery/video/audio siblings. Every other state
 * delegates to the shipped factory rendering unchanged.
 */
const factoryImageDefinition = starterComponents['publisher.image']
if (factoryImageDefinition) {
  starterComponents['publisher.image'] = {
    ...factoryImageDefinition,
    render: (props) => {
      if (typeof props.imageUnavailable === 'string')
        return compositionShell(
          'publisher.image',
          props,
          <p data-image-unavailable>{props.imageUnavailable}</p>,
        )
      return factoryImageDefinition.render(props)
    },
  }
}

/**
 * Real gallery (S2-06): renders the media of a canonical album record,
 * resolved server-side into `galleryItems` with the assets' own alt text
 * and variants. Without hydration the block shows its configuration state;
 * a missing, foreign or empty album shows the resolver's reason.
 */
starterComponents['publisher.album-and-gallery'] = {
  id: 'publisher.album-and-gallery',
  version: 1,
  label: 'Album and gallery',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    album: { type: 'link', label: 'Album' },
    galleryLayout: {
      type: 'select',
      label: 'Gallery layout',
      options: ['grid', 'featured', 'masonry'],
    },
    // PX-05: opt-in lightbox (native <dialog> viewer). Unset keeps
    // the shipped rendering byte-identical.
    lightbox: { type: 'boolean', label: 'Open images in a lightbox' },
  },
  validate: () => [],
  fallback: (block) => (
    <section data-unavailable-component={block.component}>This section is unavailable.</section>
  ),
  render: (props) => {
    const items = Array.isArray(props.galleryItems)
      ? (props.galleryItems as HydratedGalleryItem[])
      : []
    if (typeof props.galleryUnavailable === 'string')
      return compositionShell(
        'publisher.album-and-gallery',
        props,
        <p data-gallery-unavailable>{props.galleryUnavailable}</p>,
      )
    if (items.length) {
      const lightbox = props.lightbox === true
      const grid = (
        <div className="rg-gallery" data-variant={text(props, 'galleryLayout', 'grid')}>
          {items.map((item, index) => {
            const media = (
              <ResponsiveMedia
                media={item.media}
                accessQuery={item.accessQuery}
                variant="inline"
                className="max-w-full h-auto rounded-lg"
              />
            )
            return (
              <figure key={`${item.media.id}:${index}`}>
                {lightbox ? (
                  <button
                    type="button"
                    className="rg-lightbox-trigger"
                    data-lightbox
                    data-caption={[item.caption, item.credits].filter(Boolean).join(' — ')}
                    aria-label={`Enlarge image${item.caption ? `: ${item.caption}` : ''}`}
                  >
                    {media}
                  </button>
                ) : (
                  media
                )}
                {item.caption || item.credits ? (
                  <figcaption>
                    {item.caption}
                    {item.credits ? (
                      <span className="rg-gallery-credits">{item.credits}</span>
                    ) : null}
                  </figcaption>
                ) : null}
              </figure>
            )
          })}
        </div>
      )
      return compositionShell(
        'publisher.album-and-gallery',
        props,
        lightbox ? (
          <MediaLightbox label={text(props, 'title', 'Gallery')}>{grid}</MediaLightbox>
        ) : (
          grid
        ),
      )
    }
    const label = referenceLabel(props.album)
    return compositionShell(
      'publisher.album-and-gallery',
      props,
      <p data-gallery-configuration>
        {label
          ? `Gallery: ${label} — its media load with the published page.`
          : 'Select an album to build this gallery.'}
      </p>,
    )
  },
}

function formFieldControl(field: FormField): ReactNode {
  const options = Array.isArray(field.validation?.options)
    ? field.validation.options.map(String)
    : []
  const shared = { name: field.key, required: Boolean(field.required) }
  switch (field.type) {
    case 'textarea':
      return <textarea {...shared} rows={4} />
    case 'select':
      return (
        <select {...shared} defaultValue="">
          <option value="" disabled>
            Choose…
          </option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      )
    case 'radio':
      return (
        <span className="rg-form-options">
          {options.map((option) => (
            <label key={option}>
              <input type="radio" name={field.key} value={option} required={field.required} />{' '}
              {option}
            </label>
          ))}
        </span>
      )
    case 'checkbox':
      return <input type="checkbox" name={field.key} value="true" />
    case 'hidden':
      return <input type="hidden" name={field.key} />
    default:
      return (
        <input
          {...shared}
          type={['email', 'number', 'date'].includes(field.type) ? field.type : 'text'}
        />
      )
  }
}

/**
 * Real form block (S2-06): renders the published schema of a canonical
 * form definition, resolved server-side by the audience form runtime
 * (site-scoped; draft or foreign forms never resolve). The form posts to
 * the form's normal public endpoint; consent wording ships with the
 * schema snapshot and the endpoint's honeypot contract is rendered.
 * PX-09 wraps the unchanged server form in the EmbeddedForm island,
 * the client half of the journey (JSON submit, per-answer-set
 * idempotency key, honest delivery state) — the same semantics as the
 * dedicated form page's PublicForm, so embedded and standalone forms
 * behave identically.
 */
starterComponents['publisher.form'] = {
  id: 'publisher.form',
  version: 1,
  label: 'Form',
  category: 'Actions',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['forms'],
  fields: { ...common, form: { type: 'link', label: 'Form' } },
  validate: () => [],
  fallback: (block) => (
    <section data-unavailable-component={block.component}>This section is unavailable.</section>
  ),
  render: (props) => {
    if (typeof props.formUnavailable === 'string')
      return compositionShell(
        'publisher.form',
        props,
        <p data-form-unavailable>{props.formUnavailable}</p>,
      )
    const definition =
      props.formDefinition && typeof props.formDefinition === 'object'
        ? (props.formDefinition as HydratedFormDefinition)
        : null
    if (!definition) {
      const label = referenceLabel(props.form)
      return compositionShell(
        'publisher.form',
        props,
        <p data-form-configuration>
          {label
            ? `Form: ${label} — its published fields load with the published page.`
            : 'Select a form to embed it here.'}
        </p>,
      )
    }
    return compositionShell(
      'publisher.form',
      props,
      <EmbeddedForm endpoint={definition.endpoint} fields={definition.fields}>
        <form method="post" action={definition.endpoint} data-form-id={definition.id}>
          {definition.fields.map((field) => (
            <div className="rg-form-field" key={field.key}>
              <label>
                {field.label}
                {field.required ? <span aria-hidden="true"> *</span> : null}
                {formFieldControl(field)}
              </label>
              {field.helpText ? <p className="rg-form-help">{field.helpText}</p> : null}
            </div>
          ))}
          <input
            type="text"
            name="honeypot"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="rg-honeypot"
          />
          {definition.consentText ? (
            <p className="rg-form-consent">{definition.consentText}</p>
          ) : null}
          <button type="submit">Submit</button>
        </form>
      </EmbeddedForm>,
    )
  },
}

/**
 * Bounded embed (S2-06): the block references a canonical video record;
 * the server resolves it through the media publishing policy, which only
 * ever yields an approved provider embed URL (or an honest unavailable
 * message). Arbitrary URLs and HTML are never accepted from props.
 */
starterComponents['publisher.custom-embed'] = {
  id: 'publisher.custom-embed',
  version: 1,
  label: 'Custom embed',
  category: 'Advanced',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: { ...common, link, variant },
  validate: () => [],
  fallback: (block) => (
    <section data-unavailable-component={block.component}>This section is unavailable.</section>
  ),
  render: (props) => {
    if (typeof props.embedUnavailable === 'string')
      return compositionShell(
        'publisher.custom-embed',
        props,
        <p data-embed-unavailable>{props.embedUnavailable}</p>,
      )
    const embed =
      props.embed && typeof props.embed === 'object' ? (props.embed as HydratedEmbed) : null
    if (!embed) {
      const label = referenceLabel(props.link)
      return compositionShell(
        'publisher.custom-embed',
        props,
        <p data-embed-configuration>
          {label
            ? `Embed: ${label} — approved embeds load with the published page.`
            : 'Select a video to embed it here.'}
        </p>,
      )
    }
    // PX-05: embeds render through the click-to-load consent facade —
    // no iframe and no third-party request until the visitor chooses
    // to play (previously the iframe loaded directly).
    return compositionShell(
      'publisher.custom-embed',
      props,
      <EmbedFacade
        src={embed.url}
        title={embed.title}
        providerLabel={providerLabelFor(embed.provider)}
      />,
    )
  },
}

starterComponents['publisher.newsletter-cta'] = {
  id: 'publisher.newsletter-cta',
  version: 1,
  label: 'Newsletter CTA',
  category: 'Actions',
  permissions: ['layout:edit'],
  capabilities: [],
  // Inline capture writes through the audience module's subscribe
  // endpoint (SITE-02 PX-04); link mode alone would not need it, but
  // the block's capture path is a module function, so the requirement
  // is declared for preflight honesty.
  requiresModules: ['newsletter'],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface', alignment: 'center' } },
  fields: {
    ...common,
    body,
    link,
    query,
    variant,
    // PX-04: 'link' preserves the shipped link-only rendering exactly;
    // 'inline' renders the real capture form on the audience
    // subscribe endpoint (double opt-in, honest status text).
    mode: { type: 'select', label: 'Capture mode', options: ['link', 'inline'] },
  },
  validate: () => [],
  render: (props) => {
    const title = text(props, 'title', 'Join our newsletter')
    const description = typeof props.body === 'string' ? props.body : 'Stay informed with updates.'
    const linkTarget =
      props.link && typeof props.link === 'object'
        ? (props.link as { href?: string; label?: string })
        : null
    const ctaHref = String(linkTarget?.href ?? '/subscribe')
    const ctaLabel = String(linkTarget?.label ?? 'Subscribe to Updates')
    const Heading = headingTag(props, 'h3')
    if (props.mode === 'inline')
      return (
        <section
          id="publisher-newsletter-cta"
          className="starter-component newsletter-widget surface-card p-6 md:p-8 rounded-2xl border border-stone-200 dark:border-stone-800 my-4 text-center"
          data-component="publisher.newsletter-cta"
          data-align={text(props, 'alignment', 'center')}
          data-spacing={text(props, 'spacing', 'normal')}
          data-width={text(props, 'width', 'standard')}
          data-background={text(props, 'background', 'surface')}
          data-emphasis={text(props, 'emphasis', 'bold')}
          data-variant={text(props, 'variant', 'contained')}
        >
          <Heading className="text-2xl md:text-3xl font-black mb-2 text-stone-900 dark:text-stone-100">
            {title}
          </Heading>
          <p className="text-stone-600 dark:text-stone-300 text-sm md:text-base mb-6 max-w-xl mx-auto">
            {description}
          </p>
          <NewsletterCapture buttonLabel={ctaLabel} />
        </section>
      )
    return (
      <section
        id="publisher-newsletter-cta"
        className="starter-component newsletter-widget surface-card p-6 md:p-8 rounded-2xl border border-stone-200 dark:border-stone-800 my-4 text-center"
        data-component="publisher.newsletter-cta"
        data-align={text(props, 'alignment', 'center')}
        data-spacing={text(props, 'spacing', 'normal')}
        data-width={text(props, 'width', 'standard')}
        data-background={text(props, 'background', 'surface')}
        data-emphasis={text(props, 'emphasis', 'bold')}
        data-variant={text(props, 'variant', 'contained')}
      >
        <Heading className="text-2xl md:text-3xl font-black mb-2 text-stone-900 dark:text-stone-100">
          {title}
        </Heading>
        <p className="text-stone-600 dark:text-stone-300 text-sm md:text-base mb-6 max-w-xl mx-auto">
          {description}
        </p>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <Link
            href={ctaHref}
            className="inline-block px-6 py-3 bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 font-bold rounded-xl text-sm transition-colors shadow-sm"
          >
            {ctaLabel} →
          </Link>
        </div>
      </section>
    )
  },
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Newsletter CTA unavailable</div>
  ),
}

starterComponents['publisher.donation'] = {
  id: 'publisher.donation',
  version: 1,
  label: 'Donation',
  category: 'Actions',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface', alignment: 'center' } },
  fields: { ...common, body, query, variant },
  validate: () => [],
  render: (props) => {
    // SITE-02 PX-04 donation dedup decision: this block is the
    // publisher-level campaign CTA — a link to the site's /donate page
    // with suggested amounts. `commerce.donation-card` is the separate
    // product-tied tip card (canonical product reference, live price,
    // commerce module). Defaults here are neutral sample copy: no
    // campaign, party, or compliance branding ships in the shared
    // registry (PX-00 finding — the previous defaults hard-coded one
    // publisher's identity into every site).
    const title = text(props, 'title', 'Support this work')
    const description =
      typeof props.body === 'string' ? props.body : 'Make a one-time contribution.'
    const Heading = headingTag(props, 'h3')
    return (
      <section
        id="publisher-donation"
        className="starter-component donation-widget surface-card p-6 md:p-8 rounded-2xl border border-stone-200 dark:border-stone-800 my-4 text-center"
        data-component="publisher.donation"
        data-align={text(props, 'alignment', 'center')}
        data-spacing={text(props, 'spacing', 'normal')}
        data-width={text(props, 'width', 'standard')}
        data-background={text(props, 'background', 'canvas')}
        data-emphasis={text(props, 'emphasis', 'bold')}
        data-variant={text(props, 'variant', 'default')}
      >
        <Heading className="text-2xl md:text-3xl font-black mb-2 text-stone-900 dark:text-stone-100">
          {title}
        </Heading>
        <p className="text-stone-600 dark:text-stone-300 text-sm md:text-base mb-6 max-w-xl mx-auto">
          {description}
        </p>
        <div
          className="flex flex-wrap justify-center gap-2 mb-6"
          role="group"
          aria-label="Suggested donation amounts"
        >
          {['10', '25', '50', '100', '250'].map((amt) => (
            <Link
              key={amt}
              href={`/donate?amount=${amt}`}
              className="px-4 py-2 bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 font-bold rounded-lg text-sm transition-colors text-stone-900 dark:text-stone-100 text-center"
            >
              ${amt}
            </Link>
          ))}
          <Link
            href="/donate"
            className="px-4 py-2 bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 font-bold rounded-lg text-sm transition-colors text-stone-900 dark:text-stone-100 text-center"
          >
            Custom
          </Link>
        </div>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
          <Link
            href="/donate"
            className="inline-block px-6 py-3 bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 font-bold rounded-xl text-sm transition-colors shadow-sm"
          >
            Donate Online Now →
          </Link>
        </div>
        <div
          data-provider-state="safe-unconfigured"
          className="mt-4 pt-4 border-t border-stone-200/60 dark:border-stone-800 text-xs text-stone-400 text-center"
        >
          Contributions processed via secure PCI-compliant processor or local test checkout when
          configured. No unverified live charges accepted.
        </div>
      </section>
    )
  },
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Donation widget unavailable</div>
  ),
}

starterComponents['publisher.product-showcase'] = {
  id: 'publisher.product-showcase',
  version: 1,
  label: 'Product showcase',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  variants: [...layoutVariantNames],
  fields: { ...common, body, query, variant, link },
  validate: () => [],
  render: (props) => {
    const title = text(props, 'title', 'Products')
    const description =
      typeof props.body === 'string'
        ? props.body
        : 'Browse published products and current availability.'
    const Heading = headingTag(props, 'h3')
    return (
      <section
        id="publisher-product-showcase"
        className="starter-component product-showcase-widget surface-card p-6 md:p-8 rounded-2xl border border-stone-200 dark:border-stone-800 my-4"
        data-component="publisher.product-showcase"
        data-align={text(props, 'alignment', 'left')}
        data-spacing={text(props, 'spacing', 'normal')}
        data-width={text(props, 'width', 'wide')}
        data-background={text(props, 'background', 'canvas')}
        data-emphasis={text(props, 'emphasis', 'normal')}
        data-variant={text(props, 'variant', 'default')}
      >
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end mb-6 gap-4">
          <div>
            <Heading className="text-2xl font-black text-stone-900 dark:text-stone-100">
              {title}
            </Heading>
            <p className="text-stone-600 dark:text-stone-300 text-sm mt-1">{description}</p>
          </div>
          <Link
            href="/store"
            className="text-sm font-bold text-red-600 hover:text-red-700 underline shrink-0"
          >
            View All Products →
          </Link>
        </div>
        <LiveProductShowcase />
      </section>
    )
  },
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Product showcase unavailable</div>
  ),
}

// RC3-20 SHOP-UX Pass 07 — commerce blocks. Props carry ONLY canonical
// references (product / category / collection IDs) and display options.
// Price and inventory are read live from the catalog at render time and
// are never stored in layout JSON, so theme switches and price changes
// cannot strand stale authoritative values in a page layout.
const productReferenceField: PresentationField = { type: 'text', label: 'Product ID' }
const requireProductReference = (props: Record<string, unknown>) =>
  typeof props.productId === 'string' && props.productId.trim()
    ? []
    : ['Choose a product for this block']

starterComponents['commerce.product-card'] = {
  id: 'commerce.product-card',
  version: 1,
  label: 'Product Card',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: { productId: productReferenceField },
  validate: requireProductReference,
  render: (props) => (
    <div data-component="commerce.product-card" data-product-ref={String(props.productId ?? '')}>
      <CommerceProductCardBlock productId={String(props.productId ?? '')} />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Product card unavailable</div>
  ),
}

starterComponents['commerce.product-grid'] = {
  id: 'commerce.product-grid',
  version: 1,
  label: 'Product Grid',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: {
    category: { type: 'text', label: 'Category slug (optional)' },
    limit: { type: 'number', label: 'Maximum products' },
    featuredOnly: {
      type: 'select',
      label: 'Featured products only',
      options: ['no', 'yes'],
    },
  },
  validate: () => [],
  render: (props) => (
    <div data-component="commerce.product-grid">
      <CommerceProductGridBlock
        category={typeof props.category === 'string' ? props.category : undefined}
        limit={typeof props.limit === 'number' ? props.limit : undefined}
        featuredOnly={props.featuredOnly === 'yes'}
      />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Product grid unavailable</div>
  ),
}

starterComponents['commerce.featured-product'] = {
  id: 'commerce.featured-product',
  version: 1,
  label: 'Featured Product',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: { productId: productReferenceField },
  validate: requireProductReference,
  render: (props) => (
    <div
      data-component="commerce.featured-product"
      data-product-ref={String(props.productId ?? '')}
    >
      <CommerceFeaturedProductBlock productId={String(props.productId ?? '')} />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Featured product unavailable</div>
  ),
}

starterComponents['commerce.collection-grid'] = {
  id: 'commerce.collection-grid',
  version: 1,
  label: 'Collection Grid',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: { collectionId: { type: 'text', label: 'Collection ID' } },
  validate: (props) =>
    typeof props.collectionId === 'string' && props.collectionId.trim()
      ? []
      : ['Choose a collection for this block'],
  render: (props) => (
    <div
      data-component="commerce.collection-grid"
      data-collection-ref={String(props.collectionId ?? '')}
    >
      <CommerceCollectionGridBlock collectionId={String(props.collectionId ?? '')} />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Collection grid unavailable</div>
  ),
}

starterComponents['commerce.buy-button'] = {
  id: 'commerce.buy-button',
  version: 1,
  label: 'Buy Button',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: {
    productId: productReferenceField,
    label: { type: 'text', label: 'Button label (optional)', maxLength: 80 },
  },
  validate: requireProductReference,
  render: (props) => (
    <div data-component="commerce.buy-button" data-product-ref={String(props.productId ?? '')}>
      <CommerceBuyButtonBlock
        productId={String(props.productId ?? '')}
        label={typeof props.label === 'string' ? props.label : undefined}
      />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Buy button unavailable</div>
  ),
}

starterComponents['commerce.cart-indicator'] = {
  id: 'commerce.cart-indicator',
  version: 1,
  label: 'Cart Indicator',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: {},
  validate: () => [],
  render: () => (
    <div data-component="commerce.cart-indicator">
      <CommerceCartIndicatorBlock />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Cart indicator unavailable</div>
  ),
}

starterComponents['commerce.membership-card'] = {
  id: 'commerce.membership-card',
  version: 1,
  label: 'Membership / Pricing Card',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: { productId: productReferenceField },
  validate: requireProductReference,
  render: (props) => (
    <div data-component="commerce.membership-card" data-product-ref={String(props.productId ?? '')}>
      <CommerceMembershipCardBlock productId={String(props.productId ?? '')} />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Membership card unavailable</div>
  ),
}

starterComponents['commerce.donation-card'] = {
  id: 'commerce.donation-card',
  version: 1,
  label: 'Donation / Tip Card',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  fields: { productId: productReferenceField },
  validate: requireProductReference,
  render: (props) => (
    <div data-component="commerce.donation-card" data-product-ref={String(props.productId ?? '')}>
      <CommerceDonationCardBlock productId={String(props.productId ?? '')} />
    </div>
  ),
  fallback: (block) => (
    <div data-unavailable-component={block.component}>Donation card unavailable</div>
  ),
}

starterComponents['publisher.pattern'] = {
  id: 'publisher.pattern',
  version: 1,
  label: 'Reusable pattern',
  category: 'Patterns',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    patternId: { type: 'text', label: 'Pattern reference' },
    patternName: { type: 'text', label: 'Pattern name' },
    patternVersion: { type: 'number', label: 'Pattern version' },
    mode: { type: 'select', label: 'Pattern mode', options: ['linked', 'snapshot'] },
    // Instance style surface (SITE-02 PX-03): the five revision-R1 style
    // properties, declared with the shared `common` definitions so a
    // pattern instance carries base style props and per-breakpoint/state
    // overrides exactly like any other block — the style engine resolves
    // them and BlockStyleScope applies them to the instance root.
    background: common.background,
    spacing: common.spacing,
    alignment: common.alignment,
    width: common.width,
    emphasis: common.emphasis,
  },
  validate: (props) => {
    if (!props.patternId) return ['Pattern reference is required']
    return []
  },
  render: (props) => (
    <div
      data-block="Reusable pattern"
      data-align={text(props, 'alignment', 'left')}
      data-spacing={text(props, 'spacing', 'normal')}
      data-width={text(props, 'width', 'standard')}
      data-bg={text(props, 'background', 'canvas')}
      data-emphasis={text(props, 'emphasis', 'normal')}
      data-pattern-instance={String(props.patternId ?? '')}
      data-pattern-name={String(props.patternName ?? '')}
      data-pattern-mode={String(props.mode ?? 'linked')}
      data-pattern-policy={
        String(props.mode ?? 'linked') === 'linked' ? 'latest-published' : 'detached-copy'
      }
      className="pattern-instance border border-dashed border-stone-300 dark:border-stone-700 p-4 rounded-xl my-2"
    >
      <div className="flex items-center gap-2 mb-2 text-xs font-mono text-stone-500">
        <span className="badge badge-brand">
          Pattern: {String(props.patternName || props.patternId)}
        </span>
        <span>v{String(props.patternVersion ?? 1)}</span>
        <span className="capitalize">({String(props.mode ?? 'linked')})</span>
      </div>
      <p className="text-xs text-stone-500">
        {String(props.mode ?? 'linked') === 'linked'
          ? 'Linked: renders the pattern’s latest published revision. Draft pattern edits stay private until the pattern is published.'
          : 'Snapshot: a detached copy frozen at insert time.'}
      </p>
    </div>
  ),
  fallback: () => (
    <div data-unavailable-component="publisher.pattern">Linked pattern unavailable</div>
  ),
}

/**
 * Two-column container (S2-05). Children live in the slot-typed props
 * `column0`/`column1`. The two render contexts supply those props
 * differently: the public renderer injects already-rendered child nodes,
 * while Puck injects SlotComponents (functions returning the zone's
 * nodes). The render normalizes both. Nesting containers inside containers
 * is rejected by the layout validator.
 */
starterComponents['publisher.columns'] = {
  id: 'publisher.columns',
  version: 1,
  label: 'Columns',
  category: 'Layout',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    column0: { type: 'slot', label: 'First column' },
    column1: { type: 'slot', label: 'Second column' },
    balance: {
      type: 'select',
      label: 'Column balance',
      options: ['equal', 'wide-left', 'wide-right'],
    },
  },
  validate: () => [],
  render: (props) => {
    const renderSlot = (value: unknown) =>
      typeof value === 'function' ? (value as () => ReactNode)() : (value as ReactNode)
    const title = typeof props.title === 'string' && props.title.trim() ? props.title : undefined
    const Heading = headingTag(props, 'h2')
    return (
      <section
        data-block="Columns"
        data-variant={text(props, 'balance', 'equal')}
        data-align={text(props, 'alignment', 'left')}
        data-spacing={text(props, 'spacing', 'normal')}
        data-width={text(props, 'width', 'standard')}
        data-bg={text(props, 'background', 'canvas')}
        data-emphasis={text(props, 'emphasis', 'normal')}
      >
        {title ? <Heading>{title}</Heading> : null}
        <div className="rg-columns" data-variant={text(props, 'balance', 'equal')}>
          <div className="rg-column">{renderSlot(props.column0)}</div>
          <div className="rg-column">{renderSlot(props.column1)}</div>
        </div>
      </section>
    )
  },
  fallback: (block) => (
    <section data-unavailable-component={block.component}>This section is unavailable.</section>
  ),
}

/**
 * Layout primitives (SITE-02 PX-03). Bounded composition containers in
 * the CAT-01 shape: each carries ONE slot field (`children`) whose
 * children are leaf blocks — containers never nest, so composition
 * depth stays at the frozen one child level (the R1 nesting ruling)
 * while the arrangement vocabulary grows past columns' two fixed
 * slots. Like columns, the two render contexts supply the slot
 * differently (rendered nodes publicly, SlotComponents in Puck);
 * `slotNode` normalizes both. The `...common` field set means the
 * revision-R1 style vocabulary and the PX-02 cascade apply to the
 * primitives unchanged, and the shell mirrors columns' attribute set
 * so the starter stylesheet's [data-block] rules paint them.
 */
const slotNode = (value: unknown): ReactNode =>
  typeof value === 'function' ? (value as () => ReactNode)() : (value as ReactNode)

const containerShell = (label: string, props: Record<string, unknown>, inner: ReactNode) => {
  const title = typeof props.title === 'string' && props.title.trim() ? props.title : undefined
  const Heading = headingTag(props, 'h2')
  return (
    <section
      data-block={label}
      data-align={text(props, 'alignment', 'left')}
      data-spacing={text(props, 'spacing', 'normal')}
      data-width={text(props, 'width', 'standard')}
      data-bg={text(props, 'background', 'canvas')}
      data-emphasis={text(props, 'emphasis', 'normal')}
    >
      {title ? <Heading>{title}</Heading> : null}
      {inner}
    </section>
  )
}

const gapField: PresentationField = {
  type: 'token',
  label: 'Gap (theme spacing)',
  options: ['compact', 'normal', 'relaxed'],
}

const containerFallback = (block: LayoutBlock) => (
  <section data-unavailable-component={block.component}>This section is unavailable.</section>
)

starterComponents['publisher.section'] = {
  id: 'publisher.section',
  version: 1,
  label: 'Section',
  category: 'Layout',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    children: { type: 'slot', label: 'Section content' },
  },
  validate: () => [],
  render: (props) => containerShell('Section', props, slotNode(props.children)),
  fallback: containerFallback,
}

starterComponents['publisher.stack'] = {
  id: 'publisher.stack',
  version: 1,
  label: 'Stack',
  category: 'Layout',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    gap: gapField,
    children: { type: 'slot', label: 'Stack items' },
  },
  validate: () => [],
  render: (props) =>
    containerShell(
      'Stack',
      props,
      <div className="rg-stack" data-gap={text(props, 'gap', 'normal')}>
        {slotNode(props.children)}
      </div>,
    ),
  fallback: containerFallback,
}

starterComponents['publisher.flex'] = {
  id: 'publisher.flex',
  version: 1,
  label: 'Flex row',
  category: 'Layout',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    gap: gapField,
    wrap: { type: 'boolean', label: 'Wrap items onto multiple lines' },
    justify: {
      type: 'select',
      label: 'Justify content',
      options: ['start', 'center', 'end', 'between'],
    },
    children: { type: 'slot', label: 'Row items' },
  },
  validate: () => [],
  render: (props) =>
    containerShell(
      'Flex row',
      props,
      <div
        className="rg-flex"
        data-gap={text(props, 'gap', 'normal')}
        data-wrap={props.wrap === true ? 'true' : 'false'}
        data-justify={text(props, 'justify', 'start')}
      >
        {slotNode(props.children)}
      </div>,
    ),
  fallback: containerFallback,
}

starterComponents['publisher.grid'] = {
  id: 'publisher.grid',
  version: 1,
  label: 'Grid',
  category: 'Layout',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    gap: gapField,
    columns: {
      type: 'select',
      label: 'Columns',
      options: ['2', '3', '4', 'auto-fit'],
    },
    children: { type: 'slot', label: 'Grid items' },
  },
  validate: () => [],
  render: (props) =>
    containerShell(
      'Grid',
      props,
      <div
        className="rg-grid"
        data-gap={text(props, 'gap', 'normal')}
        data-columns={text(props, 'columns', '3')}
      >
        {slotNode(props.children)}
      </div>,
    ),
  fallback: containerFallback,
}

/**
 * Widget kit A (SITE-02 PX-04): Foundation, Hero/storytelling, and
 * Business/trust components.
 *
 * The legacy components below were generic-factory shells (PX-00:
 * faq rendered no accordion, comparison-table no table, chart-and-stat
 * no chart, video/audio no player, team no people). Each override
 * KEEPS the exact legacy field set and only ADDS fields — narrowing a
 * field or an option list would invalidate already-published layouts —
 * and renders the real widget. New behavior switches live in new
 * select fields, never in the shared `variant` options.
 *
 * The presentation field vocabulary has no repeatable/array type, so
 * list-shaped kit data (FAQ items, table rows, stats, tiers, members,
 * testimonials…) uses bounded fixed slots — the established
 * `publisher.navigation` link/secondaryLink/tertiaryLink pattern.
 * Unfilled slots render nothing; a block with no filled slots falls
 * back to the generic body/query rendering it shipped with, so
 * existing published layouts render unchanged.
 */

const textField = (label: string, maxLength = 300): PresentationField => ({
  type: 'text',
  label,
  maxLength,
})
const longField = (label: string, maxLength = 2000): PresentationField => ({
  type: 'long-text',
  label,
  maxLength,
})
const numberedFields = (
  count: number,
  build: (n: number) => Record<string, PresentationField>,
): Record<string, PresentationField> => {
  const fields: Record<string, PresentationField> = {}
  for (let n = 1; n <= count; n++) Object.assign(fields, build(n))
  return fields
}
const propText = (props: Record<string, unknown>, key: string): string =>
  typeof props[key] === 'string' ? String(props[key]).trim() : ''
const propNumber = (props: Record<string, unknown>, key: string): number | null =>
  typeof props[key] === 'number' && Number.isFinite(props[key]) ? (props[key] as number) : null
/** Index of the last non-empty string, or -1 (Array.prototype.findLastIndex
 * is outside this repo's TS lib target). */
const lastTextIndex = (values: string[]): number => {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (values[index]) return index
  }
  return -1
}

const kitFallback = (block: LayoutBlock) => (
  <section data-unavailable-component={block.component}>This section is unavailable.</section>
)

/** Shell for kit components: the same [data-block] attribute set the
 * factory and the PX-03 primitives emit, so the starter stylesheet's
 * base cascade and the PX-02 style engine paint kit blocks unchanged.
 * The heading renders only when a title is set (the container-shell
 * rule); renderers stay synchronous and pure. `sectionAttrs` adds
 * data attributes to the section itself for contracts that belong to
 * the block's outer box — e.g. sticky placement (SITE-04 CE-04,
 * CE04-02): the shell inserts region output unwrapped, so the
 * section is the element whose parent spans the page; an inner
 * element can never travel outside this section's own box. */
const kitShell = (
  id: string,
  label: string,
  props: Record<string, unknown>,
  children: ReactNode,
  sectionAttrs?: Record<string, string | undefined>,
): ReactNode => {
  const Heading = headingTag(props, 'h2')
  const title = propText(props, 'title')
  return (
    <section
      data-block={label}
      data-component={id}
      data-align={text(props, 'alignment', 'left')}
      data-spacing={text(props, 'spacing', 'normal')}
      data-width={text(props, 'width', 'standard')}
      data-bg={text(props, 'background', 'canvas')}
      data-emphasis={text(props, 'emphasis', 'normal')}
      data-variant={text(props, 'variant', 'default')}
      {...sectionAttrs}
    >
      {title ? <Heading>{title}</Heading> : null}
      {children}
    </section>
  )
}

/** Shell for commerce kit components (SITE-02 PX-08): the kitShell
 * attribute set, but NO heading — commerce blocks render no heading
 * by design (the RC4-03 component contracts), matching the existing
 * commerce family, which also carries no title/heading fields. */
const commerceShell = (
  id: string,
  label: string,
  props: Record<string, unknown>,
  children: ReactNode,
): ReactNode => (
  <section
    data-block={label}
    data-component={id}
    data-align={text(props, 'alignment', 'left')}
    data-spacing={text(props, 'spacing', 'normal')}
    data-width={text(props, 'width', 'standard')}
    data-bg={text(props, 'background', 'canvas')}
    data-emphasis={text(props, 'emphasis', 'normal')}
    data-variant={text(props, 'variant', 'default')}
  >
    {children}
  </section>
)

/** The generic body/query rendering the factory shipped, kept as the
 * fallback for kit blocks whose new slots are all unfilled. */
const genericBody = (props: Record<string, unknown>): ReactNode => (
  <>
    {Array.isArray(props.queryResults) ? (
      <ul>
        {(props.queryResults as Array<{ id: string; title: string; href: string }>).map((item) => (
          <li key={item.id}>
            <a href={item.href}>{item.title}</a>
          </li>
        ))}
      </ul>
    ) : null}
    {typeof props.body === 'string' && props.body.trim() ? <p>{props.body}</p> : null}
  </>
)

/** Media prop → node, mirroring the factory's rendering: a canonical
 * /media/<id> reference renders through ResponsiveMedia; any other
 * href renders as a plain image with the reference label as alt. */
const mediaNode = (value: unknown): ReactNode => {
  if (!value || typeof value !== 'object') return null
  const href = String((value as { href?: string }).href ?? '')
  const label = String((value as { label?: string }).label ?? '')
  const match = href.match(/\/media\/([a-f0-9-]+)/i)
  if (match)
    return (
      <ResponsiveMedia
        media={{ id: match[1], altText: label }}
        variant="inline"
        className="max-w-full h-auto rounded-lg"
      />
    )
  if (!href) return null
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={href} alt={label} className="max-w-full h-auto rounded-lg" loading="lazy" />
}

/** FAQ — a real accordion on native <details>/<summary>: keyboard
 * operable, focusable, and functional with no client JavaScript
 * (platform-first; the standalone accordion/tabs runtime is PX-06). */
starterComponents['publisher.faq'] = {
  id: 'publisher.faq',
  version: 1,
  label: 'FAQ',
  category: 'Content',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    openFirst: { type: 'boolean', label: 'Open the first question by default' },
    ...numberedFields(6, (n) => ({
      [`question${n}`]: textField(`Question ${n}`, 200),
      [`answer${n}`]: longField(`Answer ${n}`),
    })),
  },
  validate: () => [],
  render: (props) => {
    const items = [1, 2, 3, 4, 5, 6]
      .map((n) => ({
        question: propText(props, `question${n}`),
        answer: propText(props, `answer${n}`),
      }))
      .filter((item) => item.question)
    if (!items.length) return kitShell('publisher.faq', 'FAQ', props, genericBody(props))
    return kitShell(
      'publisher.faq',
      'FAQ',
      props,
      <div className="rg-faq">
        {items.map((item, index) => (
          <details key={index} open={props.openFirst === true && index === 0}>
            <summary>{item.question}</summary>
            {item.answer ? <p>{item.answer}</p> : null}
          </details>
        ))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Comparison table — a real semantic table: column and row headers
 * carry scope, and the wrapper is the §9.2 intentionally-scrollable
 * region (focusable, labelled) so a wide table never forces page
 * overflow at 320px. */
starterComponents['publisher.comparison-table'] = {
  id: 'publisher.comparison-table',
  version: 1,
  label: 'Comparison table',
  category: 'Data',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    rowHeader: textField('First column heading', 120),
    column1Header: textField('Column 1 heading', 120),
    column2Header: textField('Column 2 heading', 120),
    column3Header: textField('Column 3 heading', 120),
    ...numberedFields(6, (n) => ({
      [`row${n}Label`]: textField(`Row ${n} label`, 160),
      [`row${n}Value1`]: textField(`Row ${n} — column 1`, 160),
      [`row${n}Value2`]: textField(`Row ${n} — column 2`, 160),
      [`row${n}Value3`]: textField(`Row ${n} — column 3`, 160),
    })),
  },
  validate: () => [],
  render: (props) => {
    const rows = [1, 2, 3, 4, 5, 6]
      .map((n) => ({
        label: propText(props, `row${n}Label`),
        values: [1, 2, 3].map((c) => propText(props, `row${n}Value${c}`)),
      }))
      .filter((row) => row.label || row.values.some(Boolean))
    if (!rows.length)
      return kitShell('publisher.comparison-table', 'Comparison table', props, genericBody(props))
    const headers = [1, 2, 3].map((c) => propText(props, `column${c}Header`))
    // Value columns actually in use: a trailing column with neither a
    // header nor any cell value is dropped so the table stays honest.
    const valueColumns = Math.max(
      lastTextIndex(headers) + 1,
      ...rows.map((row) => lastTextIndex(row.values) + 1),
      1,
    )
    const title = propText(props, 'title')
    return kitShell(
      'publisher.comparison-table',
      'Comparison table',
      props,
      <div
        className="rg-table-scroll"
        tabIndex={0}
        role="region"
        aria-label={title ? `${title} — comparison table` : 'Comparison table'}
      >
        <table className="rg-table">
          {headers.some(Boolean) || propText(props, 'rowHeader') ? (
            <thead>
              <tr>
                <th scope="col">{propText(props, 'rowHeader')}</th>
                {headers.slice(0, valueColumns).map((header, index) => (
                  <th scope="col" key={index}>
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <th scope="row">{row.label}</th>
                {row.values.slice(0, valueColumns).map((value, cellIndex) => (
                  <td key={cellIndex}>{value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Chart and stat — real stat figures and a real bar render. The
 * `display` select is new (the shared `variant` options are untouched):
 * 'stats' renders up to four value/label figures; 'bars' renders up to
 * six labelled bars whose fill is the bounded 0–100 number and whose
 * value is also present as text, so the chart never encodes meaning in
 * geometry alone. */
starterComponents['publisher.chart-and-stat'] = {
  id: 'publisher.chart-and-stat',
  version: 1,
  label: 'Chart and stat',
  category: 'Data',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    display: { type: 'select', label: 'Display', options: ['stats', 'bars'] },
    ...numberedFields(4, (n) => ({
      [`stat${n}Value`]: textField(`Stat ${n} value`, 40),
      [`stat${n}Label`]: textField(`Stat ${n} label`, 120),
    })),
    ...numberedFields(6, (n) => ({
      [`bar${n}Label`]: textField(`Bar ${n} label`, 120),
      [`bar${n}Value`]: {
        type: 'number',
        label: `Bar ${n} value (percent)`,
        min: 0,
        max: 100,
      } satisfies PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    if (props.display === 'bars') {
      const bars = [1, 2, 3, 4, 5, 6]
        .map((n) => ({
          label: propText(props, `bar${n}Label`),
          value: propNumber(props, `bar${n}Value`),
        }))
        .filter((bar) => bar.label && bar.value !== null)
      if (!bars.length)
        return kitShell('publisher.chart-and-stat', 'Chart and stat', props, genericBody(props))
      return kitShell(
        'publisher.chart-and-stat',
        'Chart and stat',
        props,
        <div className="rg-bars">
          {bars.map((bar, index) => (
            <div className="rg-bar" key={index}>
              <span className="rg-bar-label">{bar.label}</span>
              <span className="rg-bar-track" aria-hidden="true">
                <span className="rg-bar-fill" style={{ width: `${bar.value}%` }} />
              </span>
              <span className="rg-bar-value">{bar.value}%</span>
            </div>
          ))}
        </div>,
      )
    }
    const stats = [1, 2, 3, 4]
      .map((n) => ({
        value: propText(props, `stat${n}Value`),
        label: propText(props, `stat${n}Label`),
      }))
      .filter((stat) => stat.value || stat.label)
    if (!stats.length)
      return kitShell('publisher.chart-and-stat', 'Chart and stat', props, genericBody(props))
    return kitShell(
      'publisher.chart-and-stat',
      'Chart and stat',
      props,
      <div className="rg-stats">
        {stats.map((stat, index) => (
          <div className="rg-stat" key={index}>
            <span className="rg-stat-value">{stat.value}</span>
            <span className="rg-stat-label">{stat.label}</span>
          </div>
        ))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Video — a real player. The block references a canonical video
 * record; the server resolver (public-queries.ts) projects it through
 * the media publishing policy into `videoProjection`: native videos
 * render the shared VideoPlayer with the asset's own playback URLs,
 * approved embeds render in the same sandboxed frame the custom-embed
 * block uses, and anything else renders the resolver's reason. Without
 * a selection the block keeps its shipped body/query rendering. */
starterComponents['publisher.video'] = {
  id: 'publisher.video',
  version: 1,
  label: 'Video',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  // The videos collection belongs to the media-studio module
  // (module registry); without it the reference cannot resolve.
  requiresModules: ['media-studio'],
  variants: [...layoutVariantNames],
  fields: { ...common, body, query, variant, link },
  validate: () => [],
  render: (props) => {
    if (typeof props.videoUnavailable === 'string')
      return kitShell(
        'publisher.video',
        'Video',
        props,
        <p data-video-unavailable>{props.videoUnavailable}</p>,
      )
    const projection =
      props.videoProjection && typeof props.videoProjection === 'object'
        ? (props.videoProjection as HydratedVideo)
        : null
    if (projection?.kind === 'embed' && projection.embedUrl)
      return kitShell(
        'publisher.video',
        'Video',
        props,
        <EmbedFacade
          src={projection.embedUrl}
          title={projection.title}
          providerLabel={providerLabelFor(projection.provider)}
        />,
      )
    if (projection?.kind === 'native' && projection.src)
      return kitShell(
        'publisher.video',
        'Video',
        props,
        <VideoPlayer
          title={projection.title}
          src={projection.src}
          hlsSrc={projection.hlsSrc}
          poster={projection.poster}
          captions={projection.captions ?? []}
        />,
      )
    const label = referenceLabel(props.link)
    if (label)
      return kitShell(
        'publisher.video',
        'Video',
        props,
        <>
          <p data-video-configuration>
            {`Video: ${label} — playback loads with the published page.`}
          </p>
          {genericBody(props)}
        </>,
      )
    return kitShell('publisher.video', 'Video', props, genericBody(props))
  },
  fallback: kitFallback,
}

/** Audio — a real podcast player. The block references a canonical
 * podcast episode; the resolver projects it under the episode page's
 * own rules into `audioProjection`. A members-gated episode renders
 * the player's locked state and NO audio URL; an open episode renders
 * the shared PodcastPlayer with its bounded chapter list. */
starterComponents['publisher.audio'] = {
  id: 'publisher.audio',
  version: 1,
  label: 'Audio',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  // The podcast-episodes collection belongs to the media-studio
  // module (module registry); without it the reference cannot resolve.
  requiresModules: ['media-studio'],
  variants: [...layoutVariantNames],
  fields: { ...common, body, query, variant, link },
  validate: () => [],
  render: (props) => {
    if (typeof props.audioUnavailable === 'string')
      return kitShell(
        'publisher.audio',
        'Audio',
        props,
        <p data-audio-unavailable>{props.audioUnavailable}</p>,
      )
    const projection =
      props.audioProjection && typeof props.audioProjection === 'object'
        ? (props.audioProjection as HydratedAudio)
        : null
    if (projection?.locked)
      return kitShell(
        'publisher.audio',
        'Audio',
        props,
        <PodcastPlayer title={projection.title} locked />,
      )
    if (projection?.src)
      return kitShell(
        'publisher.audio',
        'Audio',
        props,
        <PodcastPlayer
          title={projection.title}
          src={projection.src}
          type={projection.mimeType ?? 'audio/mpeg'}
          chapters={projection.chapters ?? []}
        />,
      )
    const label = referenceLabel(props.link)
    if (label)
      return kitShell(
        'publisher.audio',
        'Audio',
        props,
        <>
          <p data-audio-configuration>
            {`Episode: ${label} — playback loads with the published page.`}
          </p>
          {genericBody(props)}
        </>,
      )
    return kitShell('publisher.audio', 'Audio', props, genericBody(props))
  },
  fallback: kitFallback,
}

/** Team — real member cards: name, role, bio, and a photo through the
 * same media rendering the factory uses. */
starterComponents['publisher.team'] = {
  id: 'publisher.team',
  version: 1,
  label: 'Team',
  category: 'People',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    query,
    variant,
    ...numberedFields(4, (n) => ({
      [`member${n}Name`]: textField(`Member ${n} name`, 120),
      [`member${n}Role`]: textField(`Member ${n} role`, 120),
      [`member${n}Bio`]: longField(`Member ${n} bio`, 600),
      [`member${n}Photo`]: { type: 'media', label: `Member ${n} photo` } as PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    const members = [1, 2, 3, 4]
      .map((n) => ({
        name: propText(props, `member${n}Name`),
        role: propText(props, `member${n}Role`),
        bio: propText(props, `member${n}Bio`),
        photo: mediaNode(props[`member${n}Photo`]),
      }))
      .filter((member) => member.name)
    if (!members.length) return kitShell('publisher.team', 'Team', props, genericBody(props))
    return kitShell(
      'publisher.team',
      'Team',
      props,
      <div className="rg-team">
        {members.map((member, index) => (
          <article className="rg-team-member" key={index}>
            {member.photo}
            <p className="rg-item-title">{member.name}</p>
            {member.role ? <p className="rg-team-role">{member.role}</p> : null}
            {member.bio ? <p>{member.bio}</p> : null}
          </article>
        ))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Pull quote — a real blockquote with attribution. The quote text is
 * the block's body; the title remains the section heading. */
starterComponents['publisher.pull-quote'] = {
  id: 'publisher.pull-quote',
  version: 1,
  label: 'Pull quote',
  category: 'Content',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    attribution: textField('Attribution', 160),
  },
  validate: () => [],
  render: (props) => {
    const quote = typeof props.body === 'string' ? props.body.trim() : ''
    const attribution = propText(props, 'attribution')
    if (!quote) return kitShell('publisher.pull-quote', 'Pull quote', props, genericBody(props))
    return kitShell(
      'publisher.pull-quote',
      'Pull quote',
      props,
      <figure className="rg-pull-quote">
        <blockquote>
          <p>{quote}</p>
        </blockquote>
        {attribution ? <figcaption>— {attribution}</figcaption> : null}
      </figure>,
    )
  },
  fallback: kitFallback,
}

/** Feature grid — real feature cards (icon, title, text) when feature
 * slots are filled; with no feature filled it delegates to the factory
 * rendering it shipped with, byte for byte, so existing layouts —
 * including query-driven ones — render unchanged. */
const featureGridFactoryRender = starterComponents['publisher.feature-grid'].render
starterComponents['publisher.feature-grid'] = {
  id: 'publisher.feature-grid',
  version: 1,
  label: 'Feature grid',
  category: 'Content',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    ...numberedFields(6, (n) => ({
      [`feature${n}Title`]: textField(`Feature ${n} title`, 120),
      [`feature${n}Text`]: longField(`Feature ${n} text`, 600),
      [`feature${n}Icon`]: {
        type: 'select',
        label: `Feature ${n} icon`,
        options: [...KIT_ICON_NAMES],
      } as PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    const features = [1, 2, 3, 4, 5, 6]
      .map((n) => ({
        title: propText(props, `feature${n}Title`),
        text: propText(props, `feature${n}Text`),
        icon: props[`feature${n}Icon`],
      }))
      .filter((feature) => feature.title)
    if (!features.length) return featureGridFactoryRender(props)
    return kitShell(
      'publisher.feature-grid',
      'Feature grid',
      props,
      <div className="rg-feature-grid">
        {features.map((feature, index) => (
          <article className="rg-feature" key={index}>
            {isKitIconName(feature.icon) ? <KitIcon name={feature.icon} /> : null}
            <p className="rg-item-title">{feature.title}</p>
            {feature.text ? <p>{feature.text}</p> : null}
          </article>
        ))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Contact form placeholder — RETIRED (PX-00 disposition, PX-04
 * resolution). The id stays registered so published snapshots keep
 * validating and rendering, and it leaves the editor palette (see
 * puck-adapter `paletteFor`): new contact forms are built with the
 * real `publisher.form`. A placeholder block whose operator selected
 * a form delegates to the real form rendering (the resolver projects
 * its schema exactly like a form block); a placeholder with no form
 * selected renders its legacy generic output byte for byte. */
const contactFormPlaceholderLegacy = simple(
  'publisher.contact-form-placeholder',
  'Contact form placeholder',
  'Actions',
  {
    ...common,
    body,
    query,
    variant,
  },
)
starterComponents['publisher.contact-form-placeholder'] = {
  id: 'publisher.contact-form-placeholder',
  version: 1,
  label: 'Contact form placeholder (retired)',
  category: 'Actions',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['forms'],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    form: { type: 'link', label: 'Form' },
  },
  validate: () => [],
  render: (props) => {
    if (typeof props.formUnavailable === 'string')
      return compositionShell(
        'publisher.contact-form-placeholder',
        props,
        <p data-form-unavailable>{props.formUnavailable}</p>,
      )
    if (props.formDefinition) return starterComponents['publisher.form'].render(props)
    if (referenceLabel(props.form))
      return compositionShell(
        'publisher.contact-form-placeholder',
        props,
        <p data-form-configuration>
          {`Form: ${referenceLabel(props.form)} — its published fields load with the published page.`}
        </p>,
      )
    return contactFormPlaceholderLegacy.render(props)
  },
  fallback: kitFallback,
}

/**
 * New kit-A components. Every one ships with a meaningful default
 * state, a real renderer, typed fields, and an honest empty state:
 * social-proof and business data are never fabricated — a block with
 * no operator-entered entries says so instead of inventing reviews,
 * prices, or hours.
 */

/** Testimonials — NEW (PX-00: no testimonial component existed).
 * Provenance is structural: a quote renders only with its author's
 * name attached, the author context (role/company/relationship) is a
 * first-class field, and a rating is an explicit operator-entered
 * value — never a default. Zero entries render the configuration
 * state, not invented praise. */
starterComponents['publisher.testimonials'] = {
  id: 'publisher.testimonials',
  version: 1,
  label: 'Testimonials',
  category: 'Business',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    variant,
    display: { type: 'select', label: 'Display', options: ['grid', 'featured', 'carousel'] },
    ...numberedFields(3, (n) => ({
      [`quote${n}`]: longField(`Testimonial ${n} quote`, 1200),
      [`author${n}`]: textField(`Testimonial ${n} author`, 120),
      [`context${n}`]: textField(`Testimonial ${n} author role or context`, 160),
      [`rating${n}`]: {
        type: 'select',
        label: `Testimonial ${n} rating`,
        options: ['none', '5', '4', '3', '2', '1'],
      } as PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    const entries = [1, 2, 3]
      .map((n) => ({
        quote: propText(props, `quote${n}`),
        author: propText(props, `author${n}`),
        context: propText(props, `context${n}`),
        rating: propText(props, `rating${n}`),
      }))
      .filter((entry) => entry.quote && entry.author)
    if (!entries.length)
      return kitShell(
        'publisher.testimonials',
        'Testimonials',
        props,
        <p data-testimonials-configuration>
          No testimonials yet. Add a quote with its author’s name and context to publish social
          proof — nothing is shown here until you do.
        </p>,
      )
    const featured = props.display === 'featured'
    const cardFor = (entry: (typeof entries)[number], index: number) => (
      <figure
        className="rg-testimonial"
        data-featured={featured && index === 0 ? 'true' : undefined}
        key={index}
      >
        {entry.rating && entry.rating !== 'none' ? (
          <span className="rg-stars" role="img" aria-label={`Rated ${entry.rating} out of 5 stars`}>
            {'★'.repeat(Number(entry.rating))}
            {'☆'.repeat(5 - Number(entry.rating))}
          </span>
        ) : null}
        <blockquote>
          <p>{entry.quote}</p>
        </blockquote>
        <figcaption>
          <span className="rg-testimonial-author">{entry.author}</span>
          {entry.context ? <span className="rg-testimonial-context">{entry.context}</span> : null}
        </figcaption>
      </figure>
    )
    // PX-05: the carousel display rides the shared scroll-snap
    // carousel — the same cards, one per slide, fully keyboard
    // operable; 'grid'/'featured' render exactly as shipped.
    if (props.display === 'carousel')
      return kitShell(
        'publisher.testimonials',
        'Testimonials',
        props,
        <Carousel label={text(props, 'title', 'Testimonials')}>
          {entries.map((entry, index) => (
            <div
              className="rg-carousel-slide"
              role="group"
              aria-roledescription="slide"
              aria-label={`${index + 1} of ${entries.length}`}
              key={index}
            >
              {cardFor(entry, index)}
            </div>
          ))}
        </Carousel>,
      )
    return kitShell(
      'publisher.testimonials',
      'Testimonials',
      props,
      <div className="rg-testimonials" data-display={featured ? 'featured' : 'grid'}>
        {entries.map((entry, index) => cardFor(entry, index))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Pricing table — free-standing tiers (name, price, period, feature
 * list, CTA). This is presentation pricing an operator types; the
 * product-tied, live-priced card remains `commerce.membership-card`. */
starterComponents['publisher.pricing-table'] = {
  id: 'publisher.pricing-table',
  version: 1,
  label: 'Pricing table',
  category: 'Business',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    variant,
    ...numberedFields(3, (n) => ({
      [`tier${n}Name`]: textField(`Tier ${n} name`, 80),
      [`tier${n}Price`]: textField(`Tier ${n} price`, 40),
      [`tier${n}Period`]: textField(`Tier ${n} period (e.g. per month)`, 40),
      [`tier${n}Features`]: longField(`Tier ${n} features (one per line)`, 1200),
      [`tier${n}Cta`]: { type: 'link', label: `Tier ${n} call to action` } as PresentationField,
      [`tier${n}Featured`]: {
        type: 'boolean',
        label: `Tier ${n} featured`,
      } as PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    const tiers = [1, 2, 3]
      .map((n) => ({
        name: propText(props, `tier${n}Name`),
        price: propText(props, `tier${n}Price`),
        period: propText(props, `tier${n}Period`),
        features: propText(props, `tier${n}Features`)
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        cta:
          props[`tier${n}Cta`] && typeof props[`tier${n}Cta`] === 'object'
            ? (props[`tier${n}Cta`] as { href?: string; label?: string })
            : null,
        featured: props[`tier${n}Featured`] === true,
      }))
      .filter((tier) => tier.name)
    if (!tiers.length)
      return kitShell(
        'publisher.pricing-table',
        'Pricing table',
        props,
        <p data-pricing-configuration>
          No pricing tiers yet. Add a tier with its name and price to publish this table.
        </p>,
      )
    return kitShell(
      'publisher.pricing-table',
      'Pricing table',
      props,
      <div className="rg-pricing">
        {tiers.map((tier, index) => (
          <article
            className="rg-tier"
            data-featured={tier.featured ? 'true' : undefined}
            key={index}
          >
            <p className="rg-item-title">{tier.name}</p>
            {tier.featured ? <span className="rg-tier-badge">Featured</span> : null}
            {tier.price ? (
              <p className="rg-tier-price">
                {tier.price}
                {tier.period ? <span className="rg-tier-period"> {tier.period}</span> : null}
              </p>
            ) : null}
            {tier.features.length ? (
              <ul>
                {tier.features.map((feature, featureIndex) => (
                  <li key={featureIndex}>
                    <KitIcon name="check" size="1rem" /> {feature}
                  </li>
                ))}
              </ul>
            ) : null}
            {tier.cta?.href ? (
              <Link
                className={tier.featured ? 'btn btn-primary' : 'btn btn-secondary'}
                href={tier.cta.href}
              >
                {tier.cta.label ?? 'Get started'}
              </Link>
            ) : null}
          </article>
        ))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Business hours — a definition list of the operator's own hours.
 * No "open now" computation: server time is not the visitor's time,
 * and a wrong open/closed claim is worse than none. */
starterComponents['publisher.business-hours'] = {
  id: 'publisher.business-hours',
  version: 1,
  label: 'Business hours',
  category: 'Business',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    ...Object.fromEntries(
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => [
        `${day.toLowerCase()}Hours`,
        textField(`${day} hours`, 80),
      ]),
    ),
    note: longField('Hours note', 400),
  },
  validate: () => [],
  render: (props) => {
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
      .map((day) => ({ day, hours: propText(props, `${day.toLowerCase()}Hours`) }))
      .filter((row) => row.hours)
    if (!days.length)
      return kitShell(
        'publisher.business-hours',
        'Business hours',
        props,
        <p data-hours-configuration>No hours published yet. Add a day’s hours to publish them.</p>,
      )
    return kitShell(
      'publisher.business-hours',
      'Business hours',
      props,
      <>
        <dl className="rg-hours">
          {days.map((row) => (
            <div className="rg-hours-row" key={row.day}>
              <dt>{row.day}</dt>
              <dd>{row.hours}</dd>
            </div>
          ))}
        </dl>
        {propText(props, 'note') ? (
          <p className="rg-hours-note">{propText(props, 'note')}</p>
        ) : null}
      </>,
    )
  },
  fallback: kitFallback,
}

/** Service list — named services with descriptions and optional
 * prices, as a real list. */
starterComponents['publisher.service-list'] = {
  id: 'publisher.service-list',
  version: 1,
  label: 'Service list',
  category: 'Business',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    ...numberedFields(6, (n) => ({
      [`service${n}Name`]: textField(`Service ${n} name`, 120),
      [`service${n}Description`]: longField(`Service ${n} description`, 600),
      [`service${n}Price`]: textField(`Service ${n} price`, 60),
    })),
  },
  validate: () => [],
  render: (props) => {
    const services = [1, 2, 3, 4, 5, 6]
      .map((n) => ({
        name: propText(props, `service${n}Name`),
        description: propText(props, `service${n}Description`),
        price: propText(props, `service${n}Price`),
      }))
      .filter((service) => service.name)
    if (!services.length)
      return kitShell(
        'publisher.service-list',
        'Service list',
        props,
        <p data-services-configuration>No services yet. Add a service to publish this list.</p>,
      )
    return kitShell(
      'publisher.service-list',
      'Service list',
      props,
      <ul className="rg-services">
        {services.map((service, index) => (
          <li className="rg-service" key={index}>
            <div className="rg-service-main">
              <p className="rg-item-title">{service.name}</p>
              {service.description ? <p>{service.description}</p> : null}
            </div>
            {service.price ? <span className="rg-service-price">{service.price}</span> : null}
          </li>
        ))}
      </ul>,
    )
  },
  fallback: kitFallback,
}

/** Contact info — the site's own phone, email, address, and website,
 * each row rendered only when filled. The map embed stays BLOCKED on
 * the sovereign provider decision (PX-00): the address is text here,
 * never a third-party map iframe. Directions are owner-authored text or a plain
 * visitor-initiated external link; no provider interaction on page load. */
starterComponents['publisher.contact-info'] = {
  id: 'publisher.contact-info',
  version: 1,
  label: 'Contact info',
  category: 'Business',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    phone: textField('Phone number', 60),
    email: textField('Email address', 160),
    address: longField('Street address', 400),
    website: { type: 'link', label: 'Website' },
    directionsNote: longField('Directions and arrival information', 400),
    directionsUrl: textField('Optional HTTPS directions link', 2048),
    showMap: { type: 'boolean', label: 'Show optional verified Google Maps' },
  },
  validate: (props) =>
    props.directionsUrl && !publicDirectionsUrl(props.directionsUrl)
      ? ['Directions must be a public HTTPS link without credentials.']
      : [],
  render: (props) => {
    const phone = propText(props, 'phone')
    const email = propText(props, 'email')
    const address = propText(props, 'address')
    const directions = propText(props, 'directionsNote')
    const directionsUrl = publicDirectionsUrl(props.directionsUrl)
    const map =
      props.hydratedMap && typeof props.hydratedMap === 'object'
        ? (props.hydratedMap as { src?: string; address?: string })
        : null
    const website =
      props.website && typeof props.website === 'object'
        ? (props.website as { href?: string; label?: string })
        : null
    if (!phone && !email && !address && !website?.href && !directions && !directionsUrl)
      return kitShell(
        'publisher.contact-info',
        'Contact info',
        props,
        <p data-contact-configuration>
          No contact details yet. Add a phone number, email, or address to publish them.
        </p>,
      )
    return kitShell(
      'publisher.contact-info',
      'Contact info',
      props,
      <>
        <ul className="rg-contact">
          {phone ? (
            <li>
              <KitIcon name="phone" />{' '}
              <a href={`tel:${phone.replaceAll(/[^+\d]/g, '')}`}>{phone}</a>
            </li>
          ) : null}
          {email ? (
            <li>
              <KitIcon name="mail" /> <a href={`mailto:${email}`}>{email}</a>
            </li>
          ) : null}
          {address ? (
            <li>
              <KitIcon name="map-pin" /> <span>{address}</span>
            </li>
          ) : null}
          {directions ? (
            <li>
              <KitIcon name="map-pin" /> <span>{directions}</span>
            </li>
          ) : null}
          {directionsUrl ? (
            <li>
              <KitIcon name="map-pin" />{' '}
              <a href={directionsUrl} rel="noreferrer noopener">
                Directions (external website)
              </a>
            </li>
          ) : null}
          {website?.href ? (
            <li>
              <KitIcon name="spark" /> <a href={website.href}>{website.label ?? website.href}</a>
            </li>
          ) : null}
        </ul>
        {props.showMap === true && map?.src && map.address ? (
          <MapConsentFacade src={map.src} address={map.address} />
        ) : null}
      </>,
    )
  },
  fallback: kitFallback,
}

/** Certifications — trust badges with operator-entered labels and
 * details, shield-marked. Nothing renders until a certification is
 * actually entered; the block never claims a credential on its own. */
starterComponents['publisher.certifications'] = {
  id: 'publisher.certifications',
  version: 1,
  label: 'Certifications',
  category: 'Business',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    ...numberedFields(4, (n) => ({
      [`cert${n}Label`]: textField(`Certification ${n} label`, 120),
      [`cert${n}Detail`]: textField(`Certification ${n} detail`, 200),
    })),
  },
  validate: () => [],
  render: (props) => {
    const certs = [1, 2, 3, 4]
      .map((n) => ({
        label: propText(props, `cert${n}Label`),
        detail: propText(props, `cert${n}Detail`),
      }))
      .filter((cert) => cert.label)
    if (!certs.length)
      return kitShell(
        'publisher.certifications',
        'Certifications',
        props,
        <p data-certifications-configuration>
          No certifications yet. Add one to publish it — this block never claims a credential on its
          own.
        </p>,
      )
    return kitShell(
      'publisher.certifications',
      'Certifications',
      props,
      <ul className="rg-certifications">
        {certs.map((cert, index) => (
          <li key={index}>
            <KitIcon name="shield" />
            <span>
              <strong>{cert.label}</strong>
              {cert.detail ? <span className="rg-cert-detail">{cert.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>,
    )
  },
  fallback: kitFallback,
}

/** Steps — a real ordered list: the numbering is semantic (<ol>), so
 * assistive technology announces position without any visual trick. */
starterComponents['publisher.steps'] = {
  id: 'publisher.steps',
  version: 1,
  label: 'Steps',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    ...numberedFields(5, (n) => ({
      [`step${n}Title`]: textField(`Step ${n} title`, 120),
      [`step${n}Text`]: longField(`Step ${n} text`, 600),
    })),
  },
  validate: () => [],
  render: (props) => {
    const steps = [1, 2, 3, 4, 5]
      .map((n) => ({
        title: propText(props, `step${n}Title`),
        text: propText(props, `step${n}Text`),
      }))
      .filter((step) => step.title)
    if (!steps.length) return kitShell('publisher.steps', 'Steps', props, genericBody(props))
    return kitShell(
      'publisher.steps',
      'Steps',
      props,
      <ol className="rg-steps">
        {steps.map((step, index) => (
          <li key={index}>
            <p className="rg-item-title">{step.title}</p>
            {step.text ? <p>{step.text}</p> : null}
          </li>
        ))}
      </ol>,
    )
  },
  fallback: kitFallback,
}

/** Button group — up to three actions with per-button emphasis. */
starterComponents['publisher.button-group'] = {
  id: 'publisher.button-group',
  version: 1,
  label: 'Button group',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    ...numberedFields(3, (n) => ({
      [`button${n}`]: {
        type: 'link',
        label: `Button ${n} destination`,
      } as PresentationField,
      [`button${n}Style`]: {
        type: 'select',
        label: `Button ${n} style`,
        options: ['primary', 'secondary', 'quiet'],
      } as PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    const buttons = [1, 2, 3]
      .map((n) => {
        const target =
          props[`button${n}`] && typeof props[`button${n}`] === 'object'
            ? (props[`button${n}`] as { href?: string; label?: string })
            : null
        return {
          href: target?.href ?? '',
          label: target?.label ?? '',
          style: propText(props, `button${n}Style`) || 'secondary',
        }
      })
      .filter((button) => button.href)
    if (!buttons.length)
      return kitShell(
        'publisher.button-group',
        'Button group',
        props,
        <p data-buttons-configuration>No buttons yet. Add a destination to publish this group.</p>,
      )
    return kitShell(
      'publisher.button-group',
      'Button group',
      props,
      <div
        className="rg-button-group"
        role="group"
        aria-label={propText(props, 'title') || 'Actions'}
      >
        {buttons.map((button, index) => (
          <Link
            key={index}
            className={
              button.style === 'primary'
                ? 'btn btn-primary'
                : button.style === 'quiet'
                  ? 'btn'
                  : 'btn btn-secondary'
            }
            href={button.href}
          >
            {button.label || button.href}
          </Link>
        ))}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Divider — a semantic horizontal rule with three visual styles. */
starterComponents['publisher.divider'] = {
  id: 'publisher.divider',
  version: 1,
  label: 'Divider',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    dividerStyle: { type: 'select', label: 'Divider style', options: ['line', 'dots', 'space'] },
  },
  validate: () => [],
  render: (props) =>
    kitShell(
      'publisher.divider',
      'Divider',
      props,
      <hr className="rg-divider" data-style={text(props, 'dividerStyle', 'line')} />,
    ),
  fallback: kitFallback,
}

/** Spacer — vertical rhythm on the theme spacing scale. */
starterComponents['publisher.spacer'] = {
  id: 'publisher.spacer',
  version: 1,
  label: 'Spacer',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    size: {
      type: 'select',
      label: 'Spacer size',
      options: ['small', 'medium', 'large', 'x-large'],
    },
  },
  validate: () => [],
  render: (props) =>
    kitShell(
      'publisher.spacer',
      'Spacer',
      props,
      <div className="rg-spacer" data-size={text(props, 'size', 'medium')} aria-hidden="true" />,
    ),
  fallback: kitFallback,
}

/** Callout — an inline notice with a tone. Also covers the draft's
 * inline-notice item: one component, three tones, no fabricated
 * urgency (tones are operator-chosen). */
starterComponents['publisher.callout'] = {
  id: 'publisher.callout',
  version: 1,
  label: 'Callout',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'muted' } },
  fields: {
    ...common,
    body,
    variant,
    tone: { type: 'select', label: 'Tone', options: ['info', 'success', 'warning'] },
  },
  validate: () => [],
  render: (props) => {
    const tone = propText(props, 'tone') || 'info'
    const icon = tone === 'success' ? 'check' : tone === 'warning' ? 'shield' : 'spark'
    return kitShell(
      'publisher.callout',
      'Callout',
      props,
      <div className="rg-callout" data-tone={tone} role="note">
        <KitIcon name={icon} />
        {typeof props.body === 'string' && props.body.trim() ? <p>{props.body}</p> : null}
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Badge — a short labelled chip with a tone. */
starterComponents['publisher.badge'] = {
  id: 'publisher.badge',
  version: 1,
  label: 'Badge',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    badgeText: textField('Badge text', 60),
    tone: { type: 'select', label: 'Tone', options: ['neutral', 'brand', 'success', 'warning'] },
  },
  validate: () => [],
  render: (props) => {
    const badgeText = propText(props, 'badgeText')
    if (!badgeText)
      return kitShell(
        'publisher.badge',
        'Badge',
        props,
        <p data-badge-configuration>No badge text yet.</p>,
      )
    return kitShell(
      'publisher.badge',
      'Badge',
      props,
      <span className="rg-badge" data-tone={text(props, 'tone', 'neutral')}>
        {badgeText}
      </span>,
    )
  },
  fallback: kitFallback,
}

/** Icon — one icon from the curated set. Decorative unless the
 * operator supplies a label, in which case it carries that name. */
starterComponents['publisher.icon'] = {
  id: 'publisher.icon',
  version: 1,
  label: 'Icon',
  category: 'Foundation',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    icon: { type: 'select', label: 'Icon', options: [...KIT_ICON_NAMES] },
    size: { type: 'select', label: 'Size', options: ['small', 'medium', 'large'] },
    iconLabel: textField('Accessible label (leave empty for decorative)', 120),
  },
  validate: () => [],
  render: (props) => {
    const name = isKitIconName(props.icon) ? props.icon : 'spark'
    const size = propText(props, 'size')
    const pixels = size === 'small' ? '1rem' : size === 'large' ? '2.5rem' : '1.5rem'
    const label = propText(props, 'iconLabel')
    return kitShell(
      'publisher.icon',
      'Icon',
      props,
      <KitIcon name={name} size={pixels} label={label || undefined} />,
    )
  },
  fallback: kitFallback,
}

/** variantStyles adoption for the shipped storytelling components
 * (filed forward from PX-02/PX-03): the named variants the factory
 * already renders structurally now also carry style presets in the
 * PX-02 cascade — split heroes go wide, contained heroes sit on the
 * surface token, contained CTAs take the brand background centered. */
starterComponents['publisher.hero'].variantStyles = {
  split: { width: 'wide' },
  contained: { width: 'standard', background: 'surface' },
}
starterComponents['publisher.cta'].variantStyles = {
  contained: { background: 'brand', alignment: 'center' },
}

/* ------------------------------------------------------------------ */
/* SITE-02 PX-05 — media, motion and interaction components.           */
/* Platform-first throughout (PX-00 dependency decisions): scroll-   */
/* snap carousels, a native <dialog> lightbox, a native range-input  */
/* comparison slider, CSS marquee, and an IntersectionObserver       */
/* reveal — no carousel/animation/floating library is installed.     */
/* Every animation dies under prefers-reduced-motion (starter.css),  */
/* embeds load only after an explicit click (EmbedFacade), and       */
/* nothing autoplays with sound.                                     */
/* ------------------------------------------------------------------ */

/** Image carousel — an album's media as a scroll-snap carousel. The
 * album hydrates through the SAME resolver as the gallery
 * (`resolveGalleryBlock` is registered for this component too), so
 * availability, site scoping, and the unavailable reasons are the
 * gallery's own. All slides render server-side; the Carousel island
 * adds buttons, dots, arrow keys, and opt-in autoplay with pause. */
starterComponents['publisher.carousel'] = {
  id: 'publisher.carousel',
  version: 1,
  label: 'Image carousel',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    album: { type: 'link', label: 'Album' },
    variant,
    autoplay: { type: 'select', label: 'Autoplay', options: ['off', 'on'] },
    lightbox: { type: 'boolean', label: 'Open slides in a lightbox' },
  },
  validate: () => [],
  render: (props) => {
    const items = Array.isArray(props.galleryItems)
      ? (props.galleryItems as HydratedGalleryItem[])
      : []
    if (typeof props.galleryUnavailable === 'string')
      return compositionShell(
        'publisher.carousel',
        props,
        <p data-gallery-unavailable>{props.galleryUnavailable}</p>,
      )
    if (items.length) {
      const lightbox = props.lightbox === true
      const carousel = (
        <Carousel label={text(props, 'title', 'Image carousel')} autoplay={props.autoplay === 'on'}>
          {items.map((item, index) => {
            const media = (
              <ResponsiveMedia
                media={item.media}
                accessQuery={item.accessQuery}
                variant="inline"
                className="max-w-full h-auto rounded-lg"
              />
            )
            return (
              <div
                className="rg-carousel-slide"
                role="group"
                aria-roledescription="slide"
                aria-label={`${index + 1} of ${items.length}`}
                key={`${item.media.id}:${index}`}
              >
                <figure>
                  {lightbox ? (
                    <button
                      type="button"
                      className="rg-lightbox-trigger"
                      data-lightbox
                      data-caption={[item.caption, item.credits].filter(Boolean).join(' — ')}
                      aria-label={`Enlarge image${item.caption ? `: ${item.caption}` : ''}`}
                    >
                      {media}
                    </button>
                  ) : (
                    media
                  )}
                  {item.caption || item.credits ? (
                    <figcaption>
                      {item.caption}
                      {item.credits ? (
                        <span className="rg-gallery-credits">{item.credits}</span>
                      ) : null}
                    </figcaption>
                  ) : null}
                </figure>
              </div>
            )
          })}
        </Carousel>
      )
      return compositionShell(
        'publisher.carousel',
        props,
        lightbox ? (
          <MediaLightbox label={text(props, 'title', 'Image carousel')}>{carousel}</MediaLightbox>
        ) : (
          carousel
        ),
      )
    }
    const label = referenceLabel(props.album)
    return compositionShell(
      'publisher.carousel',
      props,
      <p data-gallery-configuration>
        {label
          ? `Carousel: ${label} — its media load with the published page.`
          : 'Select an album to build this carousel.'}
      </p>,
    )
  },
  fallback: kitFallback,
}

/** Content carousel — the bounded content query's results as slides.
 * Query hydration is the shared public-query path (this component is
 * registered in `hydratePublicQueries`); each slide is a titled link
 * card, so the carousel is useful with no JavaScript and every slide
 * is a real destination. */
starterComponents['publisher.content-carousel'] = {
  id: 'publisher.content-carousel',
  version: 1,
  label: 'Content carousel',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: { ...common, body, query, variant },
  validate: () => [],
  render: (props) => {
    const results = Array.isArray(props.queryResults)
      ? (props.queryResults as Array<{ id: string; title: string; href: string }>)
      : []
    if (!results.length)
      return kitShell('publisher.content-carousel', 'Content carousel', props, genericBody(props))
    return kitShell(
      'publisher.content-carousel',
      'Content carousel',
      props,
      <Carousel label={text(props, 'title', 'Content carousel')}>
        {results.map((item, index) => (
          <div
            className="rg-carousel-slide"
            role="group"
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${results.length}`}
            key={item.id}
          >
            <article className="rg-content-slide">
              <a href={item.href}>{item.title}</a>
            </article>
          </div>
        ))}
      </Carousel>,
    )
  },
  fallback: kitFallback,
}

/** Background-media hero (PX-05 ruling on the item PX-04 filed
 * forward): a NEW component rather than a widened `publisher.hero`
 * variant, so hero's shipped variants and R1 declarations are
 * untouched. The background is the block's media image; an optional
 * native video (resolved through the media publishing policy from
 * the `video` reference) may upgrade it — muted, looping,
 * poster-first, and never under reduced-motion or data-saver. Embed
 * videos never become backgrounds. Height and overlay are closed
 * selects; parallax is an opt-in motion choice. */
starterComponents['publisher.hero-media'] = {
  id: 'publisher.hero-media',
  version: 1,
  label: 'Background media hero',
  category: 'Introduction',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['media-studio'],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    media,
    link,
    variant,
    video: { type: 'link', label: 'Background video (optional, native only)' },
    height: { type: 'select', label: 'Height', options: ['standard', 'tall', 'fullscreen'] },
    overlay: { type: 'select', label: 'Overlay', options: ['shade', 'strong', 'none'] },
    motion: { type: 'select', label: 'Motion', options: ['none', 'parallax'] },
  },
  validate: () => [],
  render: (props) => {
    const projection =
      props.videoProjection && typeof props.videoProjection === 'object'
        ? (props.videoProjection as HydratedVideo)
        : null
    const native =
      projection?.kind === 'native' && projection.src
        ? { src: projection.src, poster: projection.poster }
        : null
    const Heading = headingTag(props, 'h2')
    const linkTarget =
      props.link && typeof props.link === 'object'
        ? (props.link as { href?: string; label?: string })
        : null
    return (
      <section
        data-block="Background media hero"
        data-component="publisher.hero-media"
        data-align={text(props, 'alignment', 'left')}
        data-spacing={text(props, 'spacing', 'normal')}
        data-width={text(props, 'width', 'full')}
        data-bg={text(props, 'background', 'canvas')}
        data-emphasis={text(props, 'emphasis', 'normal')}
        data-variant={text(props, 'variant', 'default')}
        data-height={text(props, 'height', 'standard')}
        data-overlay={text(props, 'overlay', 'shade')}
      >
        <HeroMedia
          videoSrc={native?.src}
          poster={native?.poster}
          parallax={props.motion === 'parallax'}
          background={mediaNode(props.media)}
        >
          <Heading>{text(props, 'title', 'Welcome')}</Heading>
          {typeof props.body === 'string' && props.body.trim() ? <p>{props.body}</p> : null}
          {linkTarget ? (
            <Link
              className="btn btn-primary inline-block mt-4"
              href={String(linkTarget.href ?? '/')}
            >
              {String(linkTarget.label ?? 'Learn more')}
            </Link>
          ) : null}
        </HeroMedia>
      </section>
    )
  },
  fallback: kitFallback,
}

/** Before/after comparison — two media selections and a native
 * range slider. Both images render server-side at the configured
 * split; the island only maps the slider to the clip. */
starterComponents['publisher.before-after'] = {
  id: 'publisher.before-after',
  version: 1,
  label: 'Before and after',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    beforeMedia: { type: 'media', label: 'Before image' },
    afterMedia: { type: 'media', label: 'After image' },
    beforeLabel: textField('Before label', 60),
    afterLabel: textField('After label', 60),
    position: { type: 'number', label: 'Starting split (percent)', min: 0, max: 100 },
  },
  validate: () => [],
  render: (props) => {
    const before = mediaNode(props.beforeMedia)
    const after = mediaNode(props.afterMedia)
    if (!before || !after)
      return kitShell(
        'publisher.before-after',
        'Before and after',
        props,
        <p data-before-after-configuration>
          Choose both a before and an after image to build this comparison.
        </p>,
      )
    return kitShell(
      'publisher.before-after',
      'Before and after',
      props,
      <BeforeAfter
        before={before}
        after={after}
        beforeLabel={propText(props, 'beforeLabel') || 'Before'}
        afterLabel={propText(props, 'afterLabel') || 'After'}
        initial={propNumber(props, 'position') ?? 50}
      />,
    )
  },
  fallback: kitFallback,
}

/** Logo strip — bounded logo slots as a marquee or a static row.
 * The marquee is pure CSS (duplicated track, pause on hover/focus);
 * under reduced motion it renders as the static wrapped row. Logos
 * are the operator's own media selections — no brand marks ship as
 * sample content. */
starterComponents['publisher.logo-strip'] = {
  id: 'publisher.logo-strip',
  version: 1,
  label: 'Logo strip',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    variant,
    behavior: { type: 'select', label: 'Behavior', options: ['marquee', 'static'] },
    ...numberedFields(6, (n) => ({
      [`logo${n}`]: { type: 'media', label: `Logo ${n}` } as PresentationField,
    })),
  },
  validate: () => [],
  render: (props) => {
    const logos = [1, 2, 3, 4, 5, 6]
      .map((n) => props[`logo${n}`])
      .filter(
        (value) =>
          value && typeof value === 'object' && String((value as { href?: string }).href ?? ''),
      )
    if (!logos.length)
      return kitShell(
        'publisher.logo-strip',
        'Logo strip',
        props,
        <p data-logo-configuration>Add at least one logo image to build this strip.</p>,
      )
    const behavior = props.behavior === 'static' ? 'static' : 'marquee'
    const item = (logo: unknown, key: string, hidden = false) => (
      <li className="rg-logo-item" key={key} aria-hidden={hidden || undefined}>
        {mediaNode(logo)}
      </li>
    )
    return kitShell(
      'publisher.logo-strip',
      'Logo strip',
      props,
      <div className="rg-logo-strip" data-behavior={behavior}>
        <ul className="rg-logo-track">
          {logos.map((logo, index) => item(logo, `logo-${index}`))}
          {behavior === 'marquee'
            ? logos.map((logo, index) => item(logo, `logo-dup-${index}`, true))
            : null}
        </ul>
      </div>,
    )
  },
  fallback: kitFallback,
}

/** Podcast playlist — a show's recent episodes as one player with an
 * episode list. The resolver projects episodes under the episode
 * page's own rules; members-gated episodes are listed by title with
 * NO audio URL (the lock is in the projection, not the paint). */
starterComponents['publisher.playlist'] = {
  id: 'publisher.playlist',
  version: 1,
  label: 'Podcast playlist',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['media-studio'],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    variant,
    show: { type: 'link', label: 'Podcast show' },
    limit: { type: 'number', label: 'Maximum episodes', min: 1, max: 12 },
  },
  validate: () => [],
  render: (props) => {
    if (typeof props.playlistUnavailable === 'string')
      return kitShell(
        'publisher.playlist',
        'Podcast playlist',
        props,
        <p data-playlist-unavailable>{props.playlistUnavailable}</p>,
      )
    const projection =
      props.playlistProjection && typeof props.playlistProjection === 'object'
        ? (props.playlistProjection as HydratedPlaylist)
        : null
    if (projection)
      return kitShell(
        'publisher.playlist',
        'Podcast playlist',
        props,
        <MotionReveal>
          <PlaylistPlayer title={projection.title} episodes={projection.episodes} />
        </MotionReveal>,
      )
    const label = referenceLabel(props.show)
    if (label)
      return kitShell(
        'publisher.playlist',
        'Podcast playlist',
        props,
        <p data-playlist-configuration>
          {`Playlist: ${label} — its episodes load with the published page.`}
        </p>,
      )
    return kitShell('publisher.playlist', 'Podcast playlist', props, genericBody(props))
  },
  fallback: kitFallback,
}

/** Download card — a media selection offered as a download. The
 * file serves from the canonical `/media/<id>` route (the same URL
 * the responsive-media fallback uses); the card never invents file
 * metadata it was not given. */
starterComponents['publisher.download-card'] = {
  id: 'publisher.download-card',
  version: 1,
  label: 'Download card',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    media,
    variant,
    buttonLabel: textField('Button label', 80),
  },
  validate: () => [],
  render: (props) => {
    const value =
      props.media && typeof props.media === 'object'
        ? (props.media as { href?: string; label?: string })
        : null
    const href = String(value?.href ?? '')
    if (!href)
      return kitShell(
        'publisher.download-card',
        'Download card',
        props,
        <p data-download-configuration>Select a file to offer it for download.</p>,
      )
    const match = href.match(/\/media\/([a-f0-9-]+)/i)
    const downloadHref = match ? `/media/${match[1]}` : href
    return kitShell(
      'publisher.download-card',
      'Download card',
      props,
      <MotionReveal>
        <div className="rg-download-card">
          <KitIcon name="download" size="2rem" />
          <p className="rg-download-name">{value?.label || 'Downloadable file'}</p>
          {typeof props.body === 'string' && props.body.trim() ? <p>{props.body}</p> : null}
          <a className="btn btn-primary rg-download-link" href={downloadHref} download>
            {propText(props, 'buttonLabel') || 'Download'}
          </a>
        </div>
      </MotionReveal>,
    )
  },
  fallback: kitFallback,
}

/* ------------------------------------------------------------------ */
/* SITE-02 PX-06 — premium editor interactions: the styled tabs and  */
/* accordion (ARIA-complete counterparts to the native patterns)     */
/* and the timeline. Items are numbered props, the substrate's       */
/* repeatable-item shape (faq's question1..6 pattern): a dynamic     */
/* slot-per-item is not expressible in the fixed-slot IR and is      */
/* not faked. Item titles are styled text, never headings — the      */
/* RC4-03 one-heading contract reserves the heading for the title.   */
/* ------------------------------------------------------------------ */

/** Tabs — the APG tabs pattern on the Tabs island: every panel is in
 * the server render; the island hides the inactive panels and wires
 * arrow/Home/End keyboard operation with a roving tabindex. */
starterComponents['publisher.tabs'] = {
  id: 'publisher.tabs',
  version: 1,
  label: 'Tabs',
  category: 'Content',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    ...numberedFields(4, (n) => ({
      [`tab${n}Label`]: textField(`Tab ${n} label`, 80),
      [`tab${n}Body`]: longField(`Tab ${n} content`),
    })),
  },
  validate: () => [],
  render: (props) => {
    const items = [1, 2, 3, 4]
      .map((n) => ({
        id: `tab-${n}`,
        label: propText(props, `tab${n}Label`),
        body: propText(props, `tab${n}Body`),
      }))
      .filter((item) => item.label)
    if (!items.length) return kitShell('publisher.tabs', 'Tabs', props, genericBody(props))
    return kitShell(
      'publisher.tabs',
      'Tabs',
      props,
      <Tabs
        label={propText(props, 'title') || 'Tabs'}
        items={items.map((item) => ({
          id: item.id,
          label: item.label,
          body: item.body ? <p>{item.body}</p> : <p>No content yet.</p>,
        }))}
      />,
    )
  },
  fallback: kitFallback,
}

/** Accordion — the styled APG accordion on the Accordion island.
 * `publisher.faq`'s native <details> accordion stays the JS-free
 * option; this is the variant with controlled single/multi-open
 * behavior and full keyboard navigation. */
starterComponents['publisher.accordion'] = {
  id: 'publisher.accordion',
  version: 1,
  label: 'Accordion',
  category: 'Content',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    allowMultiple: { type: 'boolean', label: 'Allow several sections open at once' },
    openFirst: { type: 'boolean', label: 'Open the first section by default' },
    ...numberedFields(6, (n) => ({
      [`item${n}Title`]: textField(`Section ${n} title`, 160),
      [`item${n}Body`]: longField(`Section ${n} content`),
    })),
  },
  validate: () => [],
  render: (props) => {
    const items = [1, 2, 3, 4, 5, 6]
      .map((n) => ({
        id: `item-${n}`,
        title: propText(props, `item${n}Title`),
        body: propText(props, `item${n}Body`),
      }))
      .filter((item) => item.title)
    if (!items.length)
      return kitShell('publisher.accordion', 'Accordion', props, genericBody(props))
    return kitShell(
      'publisher.accordion',
      'Accordion',
      props,
      <Accordion
        allowMultiple={props.allowMultiple === true}
        openFirst={props.openFirst === true}
        items={items.map((item) => ({
          id: item.id,
          title: item.title,
          body: item.body ? <p>{item.body}</p> : <p>No content yet.</p>,
        }))}
      />,
    )
  },
  fallback: kitFallback,
}

/** Timeline — a semantic ordered list of dated entries. Server
 * rendered with no runtime of its own; the optional reveal reuses
 * the PX-05 component-scoped MotionReveal island rather than
 * forking a second reveal path. Entry titles are styled text (the
 * one-heading contract); a date renders as <time> only when it is
 * an ISO calendar date, otherwise as plain text. */
starterComponents['publisher.timeline'] = {
  id: 'publisher.timeline',
  version: 1,
  label: 'Timeline',
  category: 'Content',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    body,
    query,
    variant,
    motion: {
      type: 'select',
      label: 'Motion',
      options: ['none', 'reveal'],
    },
    ...numberedFields(6, (n) => ({
      [`entry${n}Date`]: textField(`Entry ${n} date`, 40),
      [`entry${n}Title`]: textField(`Entry ${n} title`, 160),
      [`entry${n}Body`]: longField(`Entry ${n} content`),
    })),
  },
  validate: () => [],
  render: (props) => {
    const entries = [1, 2, 3, 4, 5, 6]
      .map((n) => ({
        date: propText(props, `entry${n}Date`),
        title: propText(props, `entry${n}Title`),
        body: propText(props, `entry${n}Body`),
      }))
      .filter((entry) => entry.title || entry.date)
    if (!entries.length)
      return kitShell('publisher.timeline', 'Timeline', props, genericBody(props))
    const list = (
      <ol className="rg-timeline">
        {entries.map((entry, index) => (
          <li key={index} className="rg-timeline-entry">
            {entry.date ? (
              /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? (
                <time dateTime={entry.date}>{entry.date}</time>
              ) : (
                <span className="rg-timeline-date">{entry.date}</span>
              )
            ) : null}
            {entry.title ? <p className="rg-timeline-title">{entry.title}</p> : null}
            {entry.body ? <p>{entry.body}</p> : null}
          </li>
        ))}
      </ol>
    )
    return kitShell(
      'publisher.timeline',
      'Timeline',
      props,
      props.motion === 'reveal' ? <MotionReveal>{list}</MotionReveal> : list,
    )
  },
  fallback: kitFallback,
}

/* ------------------------------------------------------------------ */
/* SITE-02 PX-07 — navigation & global surfaces. These blocks are    */
/* built for the EXISTING global slots (the layout template's        */
/* header/footer/announcement regions, rendered from published       */
/* snapshots by the frontend layout): header-nav is the global-      */
/* header block, footer-nav the global-footer block, sticky-bar the  */
/* announcement block; mega-menu and breadcrumbs also serve page     */
/* mains. Behavior lives in two small islands (NavMenu,              */
/* StickyBarDismiss); everything else is server-rendered and         */
/* current-marked by NavCurrentScope. Link data uses the substrate's */
/* bounded numbered `link` fields — there is no repeatable field     */
/* type, and none is faked.                                          */
/* ------------------------------------------------------------------ */

/** A `link` field value → a renderable nav entry, or null. Hrefs are
 * limited to internal paths, fragments, and http(s)/mailto URLs —
 * anything else (including script URLs) drops the entry silently,
 * the same fail-closed shape as the public navigation normalizer. */
const navLink = (
  props: Record<string, unknown>,
  key: string,
): { label: string; href: string } | null => {
  const value = props[key]
  if (!value || typeof value !== 'object') return null
  const href =
    typeof (value as { href?: unknown }).href === 'string'
      ? String((value as { href: string }).href).trim()
      : ''
  const label =
    typeof (value as { label?: unknown }).label === 'string'
      ? String((value as { label: string }).label).trim()
      : ''
  if (!href) return null
  if (
    !href.startsWith('#') &&
    !href.startsWith('mailto:') &&
    !(href.startsWith('/') && !href.startsWith('//')) &&
    !/^https?:\/\//i.test(href)
  )
    return null
  return { href, label: label || href }
}

const navLinkFields = (count: number, labelPrefix: string, keyPrefix = 'item') =>
  numberedFields(count, (n) => ({
    [`${keyPrefix}${n}Link`]: { ...link, label: `${labelPrefix} ${n} destination` },
  }))

/** Navigation — EXTENDED in place (PX-07). The shipped field set is
 * kept exactly and only added to (the PX-04 rule): with `display`
 * unset every already-published layout renders the shipped 3-link
 * nav unchanged; `display: 'menu'` opts into the NavMenu island over
 * all six link slots. */
starterComponents['publisher.navigation'] = {
  id: 'publisher.navigation',
  version: 1,
  label: 'Navigation',
  category: 'Navigation',
  permissions: ['layout:edit'],
  capabilities: [],
  fields: {
    ...common,
    link,
    secondaryLink: { ...link, label: 'Second destination' },
    tertiaryLink: { ...link, label: 'Third destination' },
    display: {
      type: 'select',
      label: 'Display',
      options: ['links', 'menu'],
    },
    ...numberedFields(3, (n) => ({
      [`item${n + 3}Link`]: { ...link, label: `Menu item ${n + 3} destination` },
    })),
  },
  validate: () => [],
  render: (props) => {
    const slots = ['link', 'secondaryLink', 'tertiaryLink', 'item4Link', 'item5Link', 'item6Link']
    const items = slots
      .map((key) => navLink(props, key))
      .filter((item): item is { label: string; href: string } => item !== null)
    if (props.display === 'menu' && items.length) {
      return kitShell(
        'publisher.navigation',
        'Navigation',
        props,
        <NavMenu label={propText(props, 'title') || 'Navigation'} items={items} />,
      )
    }
    // Legacy rendering: the factory's section body for this component —
    // query results, body text, then the 3-link nav (slots 4–6 are new
    // props and cannot exist in a pre-PX-07 layout).
    return kitShell(
      'publisher.navigation',
      'Navigation',
      props,
      <>
        {genericBody(props)}
        <nav aria-label={propText(props, 'title') || 'Page navigation'}>
          {items.slice(0, 3).map((item) => (
            <a key={`${item.label}:${item.href}`} href={item.href}>
              {item.label}
            </a>
          ))}
        </nav>
      </>,
    )
  },
  fallback: kitFallback,
}

/** Header navigation — the global-header block: brand link, the
 * NavMenu island (items 1–6, dropdown children on items 1–4), an
 * optional CTA, and an optional sticky placement. Placed in the
 * layout template's header slot it renders on every page from the
 * region's published snapshot. */
starterComponents['publisher.header-nav'] = {
  id: 'publisher.header-nav',
  version: 1,
  label: 'Header navigation',
  category: 'Navigation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface', spacing: 'compact' } },
  fields: {
    ...common,
    variant,
    brandLink: { ...link, label: 'Brand destination' },
    brandText: textField('Brand text (defaults to the destination label)', 80),
    ctaLink: { ...link, label: 'Call-to-action destination' },
    sticky: {
      type: 'select',
      label: 'Placement',
      options: ['static', 'sticky'],
    },
    toggleLabel: textField('Mobile menu button label', 40),
    ...navLinkFields(6, 'Menu item'),
    ...numberedFields(4, (n) => ({
      [`item${n}Child1Link`]: { ...link, label: `Menu item ${n} dropdown item 1` },
      [`item${n}Child2Link`]: { ...link, label: `Menu item ${n} dropdown item 2` },
      [`item${n}Child3Link`]: { ...link, label: `Menu item ${n} dropdown item 3` },
    })),
  },
  validate: () => [],
  render: (props) => {
    const items: NavMenuItem[] = [1, 2, 3, 4, 5, 6]
      .map((n) => {
        const item = navLink(props, `item${n}Link`)
        if (!item) return null
        const children =
          n <= 4
            ? [1, 2, 3]
                .map((m) => navLink(props, `item${n}Child${m}Link`))
                .filter((child): child is { label: string; href: string } => child !== null)
            : []
        return children.length ? { ...item, children } : item
      })
      .filter((item): item is NavMenuItem => item !== null)
    const brand = navLink(props, 'brandLink')
    const brandLabel = propText(props, 'brandText') || brand?.label
    const cta = navLink(props, 'ctaLink')
    if (!items.length && !brand && !cta)
      return kitShell('publisher.header-nav', 'Header navigation', props, genericBody(props))
    return kitShell(
      'publisher.header-nav',
      'Header navigation',
      props,
      <div className="rg-header-nav">
        {brand ? (
          <a className="rg-header-nav-brand" href={brand.href}>
            {brandLabel}
          </a>
        ) : null}
        {items.length ? (
          <NavMenu
            label={propText(props, 'title') || 'Site'}
            items={items}
            toggleLabel={propText(props, 'toggleLabel') || 'Menu'}
          />
        ) : null}
        {cta ? (
          <a className="btn btn-primary rg-header-nav-cta" href={cta.href}>
            {cta.label}
          </a>
        ) : null}
      </div>,
      // CE04-02: the sticky contract lives on the kitShell section,
      // not the inner flex div — the section's parent (the shell's
      // unwrapped region output) spans the page, while the div's
      // parent is this section, exactly as tall as the header itself,
      // which left the sticky div zero travel room.
      { 'data-sticky': props.sticky === 'sticky' ? 'sticky' : undefined },
    )
  },
  fallback: kitFallback,
}

/** Mega menu — a columned navigation panel: up to four columns, each
 * with a heading (optionally a link) and up to four links. Server
 * rendered; NavCurrentScope marks the current route. */
starterComponents['publisher.mega-menu'] = {
  id: 'publisher.mega-menu',
  version: 1,
  label: 'Mega menu',
  category: 'Navigation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    variant,
    ...numberedFields(4, (n) => ({
      [`col${n}Title`]: textField(`Column ${n} heading`, 80),
      [`col${n}Link`]: { ...link, label: `Column ${n} heading destination` },
      [`col${n}Item1Link`]: { ...link, label: `Column ${n} item 1` },
      [`col${n}Item2Link`]: { ...link, label: `Column ${n} item 2` },
      [`col${n}Item3Link`]: { ...link, label: `Column ${n} item 3` },
      [`col${n}Item4Link`]: { ...link, label: `Column ${n} item 4` },
    })),
  },
  validate: () => [],
  render: (props) => {
    const columns = [1, 2, 3, 4]
      .map((n) => ({
        title: propText(props, `col${n}Title`),
        heading: navLink(props, `col${n}Link`),
        items: [1, 2, 3, 4]
          .map((m) => navLink(props, `col${n}Item${m}Link`))
          .filter((item): item is { label: string; href: string } => item !== null),
      }))
      .filter((column) => column.items.length || column.heading || column.title)
    if (!columns.length)
      return kitShell('publisher.mega-menu', 'Mega menu', props, genericBody(props))
    return kitShell(
      'publisher.mega-menu',
      'Mega menu',
      props,
      <NavCurrentScope>
        <nav aria-label={propText(props, 'title') || 'Mega menu'} className="rg-mega">
          <div className="rg-mega-grid">
            {columns.map((column, index) => (
              <div className="rg-mega-col" key={index}>
                {column.heading ? (
                  <a className="rg-mega-col-title" href={column.heading.href}>
                    {column.title || column.heading.label}
                  </a>
                ) : column.title ? (
                  <p className="rg-mega-col-title">{column.title}</p>
                ) : null}
                {column.items.length ? (
                  <ul>
                    {column.items.map((item) => (
                      <li key={`${item.label}:${item.href}`}>
                        <a href={item.href}>{item.label}</a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        </nav>
      </NavCurrentScope>,
    )
  },
  fallback: kitFallback,
}

/** Breadcrumbs — an author-declared trail: optional home link, up to
 * five crumbs, and an explicit current-page label rendered as the
 * trail's `aria-current` end. (Hierarchy-derived trails are PX-08's
 * resolver work; nothing here guesses the page's ancestry.) */
starterComponents['publisher.breadcrumbs'] = {
  id: 'publisher.breadcrumbs',
  version: 1,
  label: 'Breadcrumbs',
  category: 'Navigation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    variant,
    homeLink: { ...link, label: 'Home destination' },
    ...numberedFields(5, (n) => ({
      [`crumb${n}Link`]: { ...link, label: `Crumb ${n} destination` },
    })),
    currentLabel: textField('Current page label', 120),
  },
  validate: () => [],
  render: (props) => {
    const home = navLink(props, 'homeLink')
    const crumbs = [1, 2, 3, 4, 5]
      .map((n) => navLink(props, `crumb${n}Link`))
      .filter((item): item is { label: string; href: string } => item !== null)
    const trail = [...(home ? [home] : []), ...crumbs]
    const current = propText(props, 'currentLabel')
    if (!trail.length && !current)
      return kitShell('publisher.breadcrumbs', 'Breadcrumbs', props, genericBody(props))
    return kitShell(
      'publisher.breadcrumbs',
      'Breadcrumbs',
      props,
      <nav aria-label="Breadcrumb" className="rg-breadcrumbs">
        <ol>
          {trail.map((item) => (
            <li key={`${item.label}:${item.href}`}>
              <a href={item.href}>{item.label}</a>
            </li>
          ))}
          {current ? (
            <li>
              <span aria-current="page">{current}</span>
            </li>
          ) : null}
        </ol>
      </nav>,
    )
  },
  fallback: kitFallback,
}

/** Footer navigation — the global-footer block: up to three link
 * columns, a legal line, and privacy/terms links. */
starterComponents['publisher.footer-nav'] = {
  id: 'publisher.footer-nav',
  version: 1,
  label: 'Footer navigation',
  category: 'Navigation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'muted' } },
  fields: {
    ...common,
    variant,
    ...numberedFields(3, (n) => ({
      [`col${n}Title`]: textField(`Column ${n} heading`, 80),
      [`col${n}Item1Link`]: { ...link, label: `Column ${n} item 1` },
      [`col${n}Item2Link`]: { ...link, label: `Column ${n} item 2` },
      [`col${n}Item3Link`]: { ...link, label: `Column ${n} item 3` },
      [`col${n}Item4Link`]: { ...link, label: `Column ${n} item 4` },
    })),
    legalText: longField('Legal line', 500),
    privacyLink: { ...link, label: 'Privacy policy destination' },
    termsLink: { ...link, label: 'Terms destination' },
  },
  validate: () => [],
  render: (props) => {
    const columns = [1, 2, 3]
      .map((n) => ({
        title: propText(props, `col${n}Title`),
        items: [1, 2, 3, 4]
          .map((m) => navLink(props, `col${n}Item${m}Link`))
          .filter((item): item is { label: string; href: string } => item !== null),
      }))
      .filter((column) => column.items.length || column.title)
    const legal = propText(props, 'legalText')
    const legalLinks = [navLink(props, 'privacyLink'), navLink(props, 'termsLink')].filter(
      (item): item is { label: string; href: string } => item !== null,
    )
    if (!columns.length && !legal && !legalLinks.length)
      return kitShell('publisher.footer-nav', 'Footer navigation', props, genericBody(props))
    return kitShell(
      'publisher.footer-nav',
      'Footer navigation',
      props,
      <NavCurrentScope>
        <div className="rg-footer-nav">
          {columns.length ? (
            <nav aria-label={propText(props, 'title') || 'Footer'} className="rg-footer-main">
              <div className="rg-footer-grid">
                {columns.map((column, index) => (
                  <div className="rg-footer-col" key={index}>
                    {column.title ? <p className="rg-footer-col-title">{column.title}</p> : null}
                    {column.items.length ? (
                      <ul>
                        {column.items.map((item) => (
                          <li key={`${item.label}:${item.href}`}>
                            <a href={item.href}>{item.label}</a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>
            </nav>
          ) : null}
          {legal || legalLinks.length ? (
            <div className="rg-footer-legal">
              {legal ? <p>{legal}</p> : null}
              {legalLinks.length ? (
                <ul>
                  {legalLinks.map((item) => (
                    <li key={`${item.label}:${item.href}`}>
                      <a href={item.href}>{item.label}</a>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </NavCurrentScope>,
    )
  },
  fallback: kitFallback,
}

/** Sticky bar — the announcement-slot surface: a message, an optional
 * link, an optional dismiss button, and an optional sticky-top
 * placement. Dismissal lasts the page view only (see StickyBar). */
starterComponents['publisher.sticky-bar'] = {
  id: 'publisher.sticky-bar',
  version: 1,
  label: 'Sticky bar',
  category: 'Navigation',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'brand', spacing: 'compact' } },
  fields: {
    ...common,
    variant,
    message: textField('Message', 200),
    link,
    dismissible: {
      type: 'boolean',
      label: 'Visitor can dismiss (this page view only)',
    },
    placement: {
      type: 'select',
      label: 'Placement',
      options: ['sticky', 'static'],
    },
  },
  validate: () => [],
  render: (props) => {
    const message = propText(props, 'message')
    const action = navLink(props, 'link')
    if (!message && !action)
      return kitShell('publisher.sticky-bar', 'Sticky bar', props, genericBody(props))
    return kitShell(
      'publisher.sticky-bar',
      'Sticky bar',
      props,
      <div
        className="rg-sticky-bar"
        role="region"
        aria-label={propText(props, 'title') || 'Announcement'}
      >
        {message ? <p className="rg-sticky-bar-message">{message}</p> : null}
        {action ? (
          <a className="rg-sticky-bar-link" href={action.href}>
            {action.label}
          </a>
        ) : null}
        {props.dismissible === true ? <StickyBarDismiss /> : null}
      </div>,
      { 'data-sticky': props.placement === 'static' ? undefined : 'sticky' },
    )
  },
  fallback: kitFallback,
}

/* ------------------------------------------------------------------ */
/* SITE-02 PX-08 — dynamic bindings and queries. Every component     */
/* below renders a bounded, permission-aware projection produced     */
/* server-side by the query adapter layer (query-adapters.ts): the   */
/* query prop's results, the block binding's results, or a typed     */
/* resolver's projection. States are explicit — results, an honest   */
/* empty message, or an unavailable reason — never fabricated items. */
/* The only client code is the dependency-free QueryFilter island,   */
/* which filters the already-rendered bounded set and fetches        */
/* nothing.                                                          */
/* ------------------------------------------------------------------ */

const queryItemArticle = (item: HydratedQueryItem): ReactNode => (
  <article className="rg-query-item">
    <p className="rg-query-item-title">
      {item.href ? <a href={item.href}>{item.title}</a> : item.title}
    </p>
    {item.dateISO ? <time dateTime={item.dateISO}>{item.dateISO.slice(0, 10)}</time> : null}
    {item.excerpt ? <p>{item.excerpt}</p> : null}
    {item.tags?.length ? (
      <ul className="rg-query-tags">
        {item.tags.map((tag) => (
          <li key={tag}>{tag}</li>
        ))}
      </ul>
    ) : null}
  </article>
)

/** Query list — the bounded content query (the block's `query` prop,
 * or its revision-R1 query binding) rendered as a list or grid of
 * item templates: title link, date, excerpt, tags. Optional visitor
 * tag filtering runs over the projected set only. */
starterComponents['publisher.query-list'] = {
  id: 'publisher.query-list',
  version: 1,
  label: 'Query list',
  category: 'Queries',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    query,
    variant,
    layout: { type: 'select', label: 'Layout', options: ['list', 'grid'] },
    filter: { type: 'select', label: 'Visitor filter', options: ['none', 'tags'] },
    emptyMessage: { type: 'text', label: 'Empty message', maxLength: 200 },
  },
  validate: () => [],
  render: (props) => {
    if (typeof props.bindingUnavailable === 'string')
      return kitShell(
        'publisher.query-list',
        'Query list',
        props,
        <p data-query-unavailable>{props.bindingUnavailable}</p>,
      )
    if (typeof props.queryUnavailable === 'string' && !Array.isArray(props.bindingResults))
      return kitShell(
        'publisher.query-list',
        'Query list',
        props,
        <p data-query-unavailable>{props.queryUnavailable}</p>,
      )
    const results = (
      Array.isArray(props.bindingResults)
        ? props.bindingResults
        : Array.isArray(props.queryResults)
          ? props.queryResults
          : null
    ) as HydratedQueryItem[] | null
    if (!results)
      return kitShell(
        'publisher.query-list',
        'Query list',
        props,
        <div data-query-state="sample">{genericBody(props)}</div>,
      )
    if (!results.length)
      return kitShell(
        'publisher.query-list',
        'Query list',
        props,
        <p data-query-empty>{propText(props, 'emptyMessage') || 'Nothing to show yet.'}</p>,
      )
    const items = results.map((item) => (
      <li
        key={item.id}
        data-filter-item
        data-filter-values={(item.tags ?? []).map((tag) => tag.replaceAll('|', ' ')).join('|')}
      >
        {queryItemArticle(item)}
      </li>
    ))
    const list =
      text(props, 'layout', 'list') === 'grid' ? (
        <ul className="rg-query-grid">{items}</ul>
      ) : (
        <ul className="rg-query-list">{items}</ul>
      )
    const distinctTags = [...new Set(results.flatMap((item) => [...(item.tags ?? [])]))]
    return kitShell(
      'publisher.query-list',
      'Query list',
      props,
      props.filter === 'tags' && distinctTags.length > 1 ? (
        <QueryFilter label="Filter by tag" filters={distinctTags}>
          {list}
        </QueryFilter>
      ) : (
        list
      ),
    )
  },
  fallback: kitFallback,
}

/** Query item — ONE item, resolved through the item adapter from the
 * block's reference binding or its own reference + collection props.
 * A members-gated item renders its title with a lock note and NO
 * link; the adapter never projects its payload. */
starterComponents['publisher.query-item'] = {
  id: 'publisher.query-item',
  version: 1,
  label: 'Query item',
  category: 'Queries',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    variant,
    reference: { type: 'link', label: 'Item reference' },
    collection: {
      type: 'select',
      label: 'Collection',
      options: ['content', 'events', 'albums', 'discussions'],
    },
  },
  validate: () => [],
  render: (props) => {
    const unavailable =
      typeof props.bindingUnavailable === 'string'
        ? props.bindingUnavailable
        : typeof props.queryItemUnavailable === 'string'
          ? props.queryItemUnavailable
          : null
    if (unavailable)
      return kitShell(
        'publisher.query-item',
        'Query item',
        props,
        <p data-query-unavailable>{unavailable}</p>,
      )
    const item = (
      props.bindingItem && typeof props.bindingItem === 'object'
        ? props.bindingItem
        : props.queryItem && typeof props.queryItem === 'object'
          ? props.queryItem
          : null
    ) as HydratedQueryItem | null
    if (!item)
      return kitShell(
        'publisher.query-item',
        'Query item',
        props,
        <div data-query-state="sample">{genericBody(props)}</div>,
      )
    if (item.locked)
      return kitShell(
        'publisher.query-item',
        'Query item',
        props,
        <article className="rg-query-item">
          <p className="rg-query-item-title">{item.title}</p>
          <p data-query-locked>Members only</p>
        </article>,
      )
    return kitShell('publisher.query-item', 'Query item', props, queryItemArticle(item))
  },
  fallback: kitFallback,
}

/** Product carousel — PX-05's filed-forward commerce resolver
 * variant: the shared carousel island over server-resolved product
 * projections (the catalog route's own price and availability rules),
 * instead of the content query's title cards. */
starterComponents['commerce.product-carousel'] = {
  id: 'commerce.product-carousel',
  version: 1,
  label: 'Product carousel',
  category: 'Commerce',
  permissions: ['layout:edit'],
  capabilities: [],
  requiresModules: ['commerce'],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    variant,
    limit: { type: 'number', label: 'Maximum products', min: 1, max: 24 },
    featuredOnly: {
      type: 'select',
      label: 'Featured products only',
      options: ['no', 'yes'],
    },
    autoplay: { type: 'select', label: 'Autoplay', options: ['off', 'on'] },
  },
  validate: () => [],
  render: (props) => {
    if (typeof props.productsUnavailable === 'string')
      return commerceShell(
        'commerce.product-carousel',
        'Product carousel',
        props,
        <p data-products-unavailable>{props.productsUnavailable}</p>,
      )
    const slides = (Array.isArray(props.productSlides) ? props.productSlides : null) as
      | HydratedProductSlide[]
      | null
    if (!slides)
      return commerceShell(
        'commerce.product-carousel',
        'Product carousel',
        props,
        genericBody(props),
      )
    if (!slides.length)
      return commerceShell(
        'commerce.product-carousel',
        'Product carousel',
        props,
        <p data-products-empty>No products to show yet.</p>,
      )
    return commerceShell(
      'commerce.product-carousel',
      'Product carousel',
      props,
      <Carousel label="Product carousel" autoplay={props.autoplay === 'on'}>
        {slides.map((slide, index) => (
          <div
            className="rg-carousel-slide"
            role="group"
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${slides.length}`}
            key={slide.id}
          >
            <article className="rg-product-slide" data-product-id={slide.id}>
              <p className="rg-product-slide-name">
                <a href={slide.href}>{slide.name}</a>
              </p>
              {slide.summary ? <p>{slide.summary}</p> : null}
              <p className="rg-product-slide-price">{slide.price}</p>
              <p className="rg-product-slide-availability">
                {slide.available ? 'Available' : 'Unavailable'}
              </p>
            </article>
          </div>
        ))}
      </Carousel>,
    )
  },
  fallback: kitFallback,
}

/** Portfolio grid — PX-05's filed-forward filterable portfolio
 * surface: the site's publicly visible albums and creator projects
 * (the portfolio module's own published gate decides visibility;
 * members and private pages never reach this projection), with an
 * optional visitor filter by kind. */
starterComponents['publisher.portfolio-grid'] = {
  id: 'publisher.portfolio-grid',
  version: 1,
  label: 'Portfolio grid',
  category: 'Media',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'surface' } },
  fields: {
    ...common,
    body,
    variant,
    limit: { type: 'number', label: 'Maximum entries', min: 1, max: 24 },
    filter: { type: 'select', label: 'Visitor filter', options: ['none', 'kind'] },
  },
  validate: () => [],
  render: (props) => {
    if (typeof props.portfolioUnavailable === 'string')
      return kitShell(
        'publisher.portfolio-grid',
        'Portfolio grid',
        props,
        <p data-portfolio-unavailable>{props.portfolioUnavailable}</p>,
      )
    const entries = (Array.isArray(props.portfolioItems) ? props.portfolioItems : null) as
      | HydratedPortfolioEntry[]
      | null
    if (!entries)
      return kitShell(
        'publisher.portfolio-grid',
        'Portfolio grid',
        props,
        <div data-query-state="sample">{genericBody(props)}</div>,
      )
    if (!entries.length)
      return kitShell(
        'publisher.portfolio-grid',
        'Portfolio grid',
        props,
        <p data-portfolio-empty>This portfolio has no public work yet.</p>,
      )
    const grid = (
      <ul className="rg-portfolio-grid">
        {entries.map((entry) => (
          <li key={entry.id} data-filter-item data-filter-values={entry.kind}>
            <article className="rg-portfolio-entry">
              <p className="rg-portfolio-kind">{entry.kind === 'album' ? 'Album' : 'Project'}</p>
              <p className="rg-portfolio-title">
                <a href={entry.href}>{entry.title}</a>
              </p>
              {entry.summary ? <p>{entry.summary}</p> : null}
            </article>
          </li>
        ))}
      </ul>
    )
    const kinds = [...new Set(entries.map((entry) => entry.kind))]
    return kitShell(
      'publisher.portfolio-grid',
      'Portfolio grid',
      props,
      props.filter === 'kind' && kinds.length > 1 ? (
        <QueryFilter label="Filter by kind" filters={kinds}>
          {grid}
        </QueryFilter>
      ) : (
        grid
      ),
    )
  },
  fallback: kitFallback,
}

/* ------------------------------------------------------------------ */
/* SITE-02 PX-09 — forms and overlays. The canonical form block gains */
/* its client journey (the EmbeddedForm island above, in the form's   */
/* own render), and the conversion overlays the PX-00 audit found     */
/* missing arrive as two components: an announcement bar for the      */
/* announcement region, and a popup whose content is a native         */
/* <dialog> the PX-06 runtime opens through its existing              */
/* open-overlay action. No parallel form builder, no parallel         */
/* overlay runtime, and no new dependency: the spam/rate machinery    */
/* stays the audience endpoint's (honeypot, per-client limit,         */
/* same-origin), and overlay frequency caps are data the PX-06        */
/* runtime enforces, not a second settings system.                   */
/* ------------------------------------------------------------------ */

/** Deterministic content key (FNV-1a) for dismissal/frequency
 * storage: derived from the content itself, so editing the content
 * resets the cap — an owner who changes the message or the popup
 * gets a fresh audience, by construction. */
const contentKey = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/** Announcement bar — the announcement region's dedicated block
 * (PX-00: EXTEND — the slot existed, only cta/rich-content/pattern
 * were allowed in it). Server-rendered visible: an announcement is
 * content, not a teaser. The AnnouncementBar island adds dismissal,
 * remembered for the browser session under the content key, so a
 * dismissed bar stays dismissed and an edited message returns. */
starterComponents['publisher.announcement-bar'] = {
  id: 'publisher.announcement-bar',
  version: 1,
  label: 'Announcement bar',
  category: 'Actions',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  variantStyles: { contained: { background: 'brand', alignment: 'center' } },
  fields: {
    ...common,
    message: longField('Message', 400),
    ctaLabel: textField('Call to action label', 80),
    link,
    dismissible: { type: 'boolean', label: 'Allow visitors to dismiss the bar' },
    closeLabel: textField('Dismiss button label', 80),
  },
  validate: () => [],
  render: (props) => {
    const message = propText(props, 'message')
    if (!message)
      return compositionShell(
        'publisher.announcement-bar',
        props,
        <p data-announcement-configuration>Write an announcement to show it here.</p>,
      )
    const ctaLabel = propText(props, 'ctaLabel')
    const linkObject =
      props.link && typeof props.link === 'object' ? (props.link as { href?: string }) : null
    const href = linkObject?.href ? String(linkObject.href) : ''
    const inner = (
      <>
        <p className="rg-announcement-message">{message}</p>
        {href && ctaLabel ? (
          <a className="rg-announcement-cta" href={href}>
            {ctaLabel}
          </a>
        ) : null}
      </>
    )
    if (props.dismissible === false)
      return compositionShell(
        'publisher.announcement-bar',
        props,
        <div className="rg-announcement-bar">
          <div className="rg-announcement-content">{inner}</div>
        </div>,
      )
    return compositionShell(
      'publisher.announcement-bar',
      props,
      <AnnouncementBar
        storageKey={`rg-announce:${contentKey(`${message}|${href}|${ctaLabel}`)}`}
        closeLabel={propText(props, 'closeLabel') || 'Dismiss'}
      >
        {inner}
      </AnnouncementBar>,
    )
  },
  fallback: kitFallback,
}

/** Popup — a conversion overlay whose content is a native <dialog>
 * (PX-00: NEW — no overlay system existed). The block renders its
 * slot children inside the dialog; a closed dialog is hidden by the
 * UA stylesheet, so the page carries no visible trace of the popup
 * until it opens. Opening is the PX-06 engine's work: any block may
 * declare an `open-overlay` interaction targeting this block (a CTA
 * click is the canonical pattern), and the runtime supplies
 * showModal, the focus trap, Escape, and focus return. The close
 * button carries the runtime's `data-overlay-close` hook.
 *
 * Frequency is an annoyance cap the runtime enforces for AUTOMATIC
 * opens only (load / viewport-enter / scroll-progress): `session`
 * (default) opens at most once per browser session, `once` at most
 * once until storage clears, `always` never caps. Visitor-initiated
 * opens are never capped. Exit-intent is deliberately absent: the
 * frozen R1 trigger vocabulary has no exit-intent trigger, and
 * inventing one inside a component would fork it — filed forward
 * for a recorded contract revision.
 *
 * The dialog's title is the block's one heading (the RC4-03
 * contract: exactly one heading per block, honouring the
 * `headingLevel` prop) rendered inside the dialog, which also takes
 * its accessible name from `aria-label`. In the editor canvas the
 * dialog stays closed — the PX-06 precedent: the canvas does not
 * execute interactions, and the popup's fields and slot are edited
 * through the outline. */
starterComponents['publisher.popup'] = {
  id: 'publisher.popup',
  version: 1,
  label: 'Popup',
  category: 'Actions',
  permissions: ['layout:edit'],
  capabilities: [],
  variants: [...layoutVariantNames],
  fields: {
    ...common,
    presentation: {
      type: 'select',
      label: 'Presentation',
      options: ['modal', 'slide-in'],
    },
    frequency: {
      type: 'select',
      label: 'Automatic-open frequency cap',
      options: ['session', 'once', 'always'],
    },
    closeLabel: textField('Close button label', 80),
    children: { type: 'slot', label: 'Popup content' },
  },
  validate: () => [],
  render: (props) => {
    const presentation = text(props, 'presentation', 'modal')
    const frequency = text(props, 'frequency', 'session')
    const title = propText(props, 'title')
    const Heading = headingTag(props, 'h2')
    const capped = frequency === 'session' || frequency === 'once'
    return (
      <section
        data-block="Popup"
        data-component="publisher.popup"
        data-align={text(props, 'alignment', 'left')}
        data-spacing={text(props, 'spacing', 'normal')}
        data-width={text(props, 'width', 'standard')}
        data-bg={text(props, 'background', 'canvas')}
        data-emphasis={text(props, 'emphasis', 'normal')}
        data-variant={text(props, 'variant', 'default')}
      >
        <dialog
          className="rg-popup-dialog"
          data-presentation={presentation}
          {...(capped
            ? {
                'data-frequency': frequency,
                'data-frequency-key': contentKey(`${title}|${presentation}|${frequency}`),
              }
            : {})}
          aria-label={title || 'Popup'}
        >
          <button
            type="button"
            className="rg-popup-close"
            data-overlay-close
            aria-label={propText(props, 'closeLabel') || 'Close'}
          >
            <KitIcon name="close" />
          </button>
          {title ? <Heading className="rg-popup-title">{title}</Heading> : null}
          {slotNode(props.children)}
        </dialog>
      </section>
    )
  },
  fallback: kitFallback,
}
