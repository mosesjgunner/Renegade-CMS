import { randomUUID } from 'node:crypto'
import type { LayoutBlock } from '../../public/page-builder'
import { resolveTheme } from '../../presentation/registry'
import type {
  LegacyThemeMapping,
  NormalizedItem,
  NormalizedMenu,
  PresentationReconstruction,
} from './types'
import { convertWordpressBlocks, type WordpressConversionOptions } from './wordpress-blocks'

/** Extract hex colors from raw CSS or HTML */
function extractColorsFromText(text?: string): {
  brand?: string
  canvas?: string
  surface?: string
  ink?: string
} {
  if (!text) return {}
  const hexMatches = text.match(/#([0-9a-fA-F]{3,8})\b/g)
  if (!hexMatches || hexMatches.length === 0) return {}

  return {
    brand: hexMatches[0],
    canvas: hexMatches[1] || '#ffffff',
    surface: hexMatches[2] || '#f8fafc',
    ink: hexMatches[3] || '#0f172a',
  }
}

function parseAbsoluteUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

/**
 * Derives and reconstructs a safe Renegade presentation layout:
 * - Design tokens derived from theme mapping or captured HTML
 * - Header global layout with navigation menu items
 * - Footer global layout with copyright and columns
 * - Post, Page, and Archive templates
 * - Reusable section patterns
 * - Draft Page layouts linked to templates
 * Strictly uses only registered Renegade components; rejects all arbitrary scripts/styles/PHP.
 */
export function reconstructPresentation(
  themeMapping: LegacyThemeMapping | undefined,
  capturedHtml: Record<string, string> | undefined,
  menus: NormalizedMenu[],
  siteInfo: { title: string; description?: string; link?: string; baseBlogUrl?: string },
  pages: NormalizedItem[],
  themeId = 'neutral-starter',
  conversionOptions?: WordpressConversionOptions,
): PresentationReconstruction {
  const resolved = resolveTheme(themeId)
  const sourceOrigin =
    parseAbsoluteUrl(siteInfo.link)?.origin ?? parseAbsoluteUrl(siteInfo.baseBlogUrl)?.origin

  // 1. Derive Theme Tokens
  const sampleHtml = capturedHtml ? Object.values(capturedHtml).join('\n') : ''
  const extractedColors = extractColorsFromText(sampleHtml)

  const themeTokens: Record<string, unknown> = {
    canvas: themeMapping?.tokens?.canvas ?? extractedColors.canvas ?? '#ffffff',
    surface: themeMapping?.tokens?.surface ?? extractedColors.surface ?? '#f8fafc',
    ink: themeMapping?.tokens?.ink ?? extractedColors.ink ?? '#0f172a',
    brand: themeMapping?.tokens?.brand ?? extractedColors.brand ?? '#2563eb',
    accent: themeMapping?.tokens?.accent ?? '#38bdf8',
    fontFamily: themeMapping?.tokens?.fontFamily ?? 'Inter, sans-serif',
    borderRadius: themeMapping?.tokens?.borderRadius ?? '8px',
    spacing: themeMapping?.tokens?.spacing ?? 'normal',
  }

  // 2. Derive Navigation & Header Global
  const primaryMenu = menus.find(({ items }) => items.length > 0)
  const navigationLinks: Array<{ label: string; href: string }> = []

  if (primaryMenu) {
    for (const item of primaryMenu.items) {
      let href = item.url
      const absolute = /^https?:\/\//i.test(href) ? parseAbsoluteUrl(href) : undefined
      if (
        absolute &&
        absolute.origin === sourceOrigin &&
        !absolute.username &&
        !absolute.password &&
        !absolute.pathname.startsWith('//')
      ) {
        href = absolute.pathname + absolute.search + absolute.hash
      }
      navigationLinks.push({
        label: item.title || 'Link',
        href: href || '/',
      })
    }
  } else {
    navigationLinks.push({ label: 'Home', href: '/' }, { label: 'Articles', href: '/articles' })
  }

  // The canonical presentation registry allows only publisher.cta,
  // publisher.rich-content and publisher.pattern in the header slot —
  // a publisher.hero block is rejected by layout validation
  // ("publisher.hero is not allowed in header"), and its plain
  // {label, href} link is not a valid chooser reference. The header
  // global therefore uses rich-content with the site title/description,
  // exactly as the footer global below does.
  const headerBlocks: LayoutBlock[] = [
    {
      id: `hdr-${randomUUID().slice(0, 8)}`,
      component: 'publisher.rich-content',
      componentVersion: 1,
      props: {
        title: themeMapping?.header?.siteTitle || siteInfo.title,
        body: siteInfo.description || '',
        alignment: 'left',
        spacing: 'compact',
        width: 'standard',
        background: 'canvas',
        emphasis: 'normal',
      },
      visible: { desktop: true, tablet: true, mobile: true },
    },
  ]

  // 3. Derive Footer Global
  const copyright =
    themeMapping?.footer?.copyrightText ||
    `© ${new Date().getFullYear()} ${siteInfo.title}. All rights reserved.`
  const footerColumns = themeMapping?.footer?.columns || [
    {
      title: 'Navigation',
      links: navigationLinks.slice(0, 4),
    },
  ]

  const footerBlocks: LayoutBlock[] = [
    {
      id: `ftr-${randomUUID().slice(0, 8)}`,
      component: 'publisher.rich-content',
      componentVersion: 1,
      props: {
        title: 'Footer',
        body: copyright,
        alignment: 'center',
        spacing: 'normal',
        width: 'standard',
        background: 'surface',
        emphasis: 'subtle',
      },
      visible: { desktop: true, tablet: true, mobile: true },
    },
  ]

  // 4. Reconstruct Templates
  // Template and pattern plan ids are the layouts' path identities
  // (__template__/<id>, __pattern__/<id>) and the pipeline's
  // find-existing keys. They must be stable across plans: a random
  // suffix made every re-import mint fresh identities, so re-importing
  // the same export duplicated every template and pattern instead of
  // finding the existing ones.
  const templateIdPost = 'tpl-post'
  const templateIdPage = 'tpl-page'
  const templateIdArchive = 'tpl-archive'

  const templates: PresentationReconstruction['templates'] = [
    {
      id: templateIdPost,
      name: 'Migrated Post Template',
      targetType: 'post',
      blocks: [
        {
          id: `post-body-${randomUUID().slice(0, 8)}`,
          component: 'publisher.editorial',
          componentVersion: 1,
          props: {},
          visible: { desktop: true, tablet: true, mobile: true },
        },
      ],
    },
    {
      id: templateIdPage,
      name: 'Migrated Page Template',
      targetType: 'page',
      blocks: [
        {
          id: `page-hero-${randomUUID().slice(0, 8)}`,
          component: 'publisher.hero',
          componentVersion: 1,
          props: {
            title: 'Page Title',
            body: 'Overview and description',
            alignment: 'left',
            spacing: 'normal',
            width: 'standard',
            background: 'canvas',
            emphasis: 'bold',
          },
          visible: { desktop: true, tablet: true, mobile: true },
        },
        {
          id: `page-body-${randomUUID().slice(0, 8)}`,
          component: 'publisher.rich-content',
          componentVersion: 1,
          props: {
            title: 'Content',
            body: 'Detailed page body content',
            alignment: 'left',
            spacing: 'normal',
            width: 'standard',
            background: 'canvas',
            emphasis: 'normal',
          },
          visible: { desktop: true, tablet: true, mobile: true },
        },
      ],
    },
    {
      id: templateIdArchive,
      name: 'Migrated Archive Template',
      targetType: 'archive',
      blocks: [
        {
          id: `arch-list-${randomUUID().slice(0, 8)}`,
          component: 'publisher.article-list',
          componentVersion: 1,
          props: {
            title: 'Latest Articles',
            alignment: 'left',
            spacing: 'normal',
            width: 'standard',
            background: 'canvas',
            emphasis: 'normal',
          },
          visible: { desktop: true, tablet: true, mobile: true },
        },
      ],
    },
  ]

  // 5. Reconstruct Reusable Patterns
  const patternIdCta = 'pat-cta'
  const patterns: PresentationReconstruction['patterns'] = [
    {
      id: patternIdCta,
      name: 'Migrated Call to Action Banner',
      category: 'Actions',
      blocks: [
        {
          id: `cta-block-${randomUUID().slice(0, 8)}`,
          component: 'publisher.cta',
          componentVersion: 1,
          props: {
            title: 'Stay Connected',
            body: 'Join our independent publishing community and stay informed.',
            alignment: 'center',
            spacing: 'normal',
            width: 'standard',
            background: 'surface',
            emphasis: 'bold',
            // No link prop: layout validation requires link props to be
            // chooser references ({siteId, id, label}) selected from the
            // target site, which does not exist at reconstruction time.
            // A plain {label, href} link is rejected ("link must be
            // selected from this site's link chooser").
          },
          visible: { desktop: true, tablet: true, mobile: true },
        },
      ],
    },
  ]

  // 6. Reconstruct Page Layouts (draft status, linked to Page Template)
  const pageLayouts: PresentationReconstruction['pages'] = []
  const conversionReports: PresentationReconstruction['conversionReports'] = []
  for (const page of pages) {
    if (page.postType !== 'page') continue
    const path = page.slug === 'home' || page.slug === 'index' ? '/' : `/${page.slug}`

    const blocks: LayoutBlock[] = [
      {
        id: `hero-${randomUUID().slice(0, 8)}`,
        component: 'publisher.hero',
        componentVersion: 1,
        props: {
          title: page.title,
          body: page.excerpt || page.title,
          alignment: 'left',
          spacing: 'normal',
          width: 'standard',
          background: 'canvas',
          emphasis: 'bold',
        },
        visible: { desktop: true, tablet: true, mobile: true },
      },
    ]

    if (page.rawContent) {
      // Semantic WordPress block conversion with complete per-region
      // accounting (S2-12). The old path sliced the raw body at 3,900
      // characters into one generic block — silent truncation. The
      // converter never truncates: long text splits across blocks, and
      // every source region lands in the page's conversion report.
      const conversion = convertWordpressBlocks(page.rawContent, conversionOptions)
      blocks.push(...conversion.blocks)
      conversionReports.push({
        path,
        pageTitle: page.title,
        sourceId: page.id,
        report: conversion.report,
        coverage: conversion.coverage,
      })
    }

    pageLayouts.push({
      path,
      name: page.title,
      templateId: templateIdPage,
      templateMode: 'inherited',
      blocks,
    })
  }

  return {
    themeId: resolved.id,
    themeTokens,
    header: {
      name: 'Global Site Header',
      blocks: headerBlocks,
      navigation: navigationLinks,
    },
    footer: {
      name: 'Global Site Footer',
      blocks: footerBlocks,
      columns: footerColumns,
      copyright,
    },
    templates,
    patterns,
    pages: pageLayouts,
    conversionReports,
  }
}
