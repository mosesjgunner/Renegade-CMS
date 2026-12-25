import { tokenStyle } from '@/modules/presentation/tokens'
import type { Configuration } from '@/modules/presentation/lifecycle'
import type { ReactNode } from 'react'
import type { Metadata } from 'next'
import localFont from 'next/font/local'

import './styles.css'
import { resolveTheme } from '@/modules/presentation/registry'
import { renderPresentation } from '@/modules/presentation/document'
import type { PresentationDocument } from '@/modules/presentation/contracts'
import { shellRegistry, themeStyle } from '@/modules/presentation/runtime'
import { DEFAULT_SITE_NAME } from '@/modules/presentation/themes/identity'
import { normalizeNavigation } from '@/modules/public/navigation'
import config from '@payload-config'
import { getPayload } from 'payload'
import { ConsentManager } from '@/modules/analytics/ConsentManager'
import { InviteBanner } from '@/modules/identity/InviteBanner'

import { resolveSiteSettings } from '@/modules/core/site-settings'
import { canRenderPublic } from '@/modules/public/contracts'
import { headers } from 'next/headers'
import { publicSiteForHost } from '@/modules/public/site-scope'
import { getSiteVisibility } from '@/modules/public/site-visibility'
import { publicMedia } from '@/modules/media/workflow'
import { loadPublicPublication } from '@/modules/public/publications'
import { requestTheme } from '@/modules/presentation/request-theme'

// Public navigation and branding are PostgreSQL-backed. They must be read at
// request time so an image build never tries to contact a deployment database.
export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  try {
    const payload = await getPayload({ config })
    const { faviconId } = await resolveSiteSettings(payload, { includeTheme: false })
    if (!faviconId) return {}

    const siteId = await publicSiteForHost(payload, (await headers()).get('host'))
    if (!siteId || (await getSiteVisibility(payload, siteId)).visibility !== 'public') return {}

    // The setting is deployment-wide. A host may only advertise its own
    // deliverable icon, under the same policy used by the public media route.
    const asset = await publicMedia(payload, faviconId)
    const site = asset?.site
    const assetSite = site && typeof site === 'object' && 'id' in site ? site.id : site
    if (assetSite !== siteId || !String(asset?.mimeType ?? '').startsWith('image/')) return {}
    return { icons: { icon: `/media/${encodeURIComponent(faviconId)}` } }
  } catch {
    // An optional icon must not interfere with the public/recovery surface.
    return {}
  }
}

// Exact redistributable Latin files and OFL notices are committed in-tree.
// No network font download is required by the build or by a visitor.
const inter = localFont({
  src: [{ path: './fonts/inter-latin-wght-normal.woff2', weight: '100 900', style: 'normal' }],
  display: 'swap',
  variable: '--font-sans',
})

const newsreader = localFont({
  src: [
    { path: './fonts/newsreader-latin-wght-normal.woff2', weight: '200 800', style: 'normal' },
    { path: './fonts/newsreader-latin-wght-italic.woff2', weight: '200 800', style: 'italic' },
  ],
  display: 'swap',
  adjustFontFallback: 'Times New Roman',
  variable: '--font-serif',
})

const jetbrainsMono = localFont({
  src: [
    { path: './fonts/jetbrains-mono-latin-wght-normal.woff2', weight: '100 800', style: 'normal' },
  ],
  display: 'swap',
  adjustFontFallback: false,
  variable: '--font-mono',
})

export default async function FrontendLayout({ children }: { children: ReactNode }) {
  let siteName = DEFAULT_SITE_NAME
  let themeId: string | undefined
  let themeConfiguration: Configuration | null | undefined
  let siteDescription = ''
  let logoUrl: string | null = null
  let footerText: string | null = null
  let navigation = normalizeNavigation([])
  let siteId: string | undefined
  const globalRegions: Partial<Record<'header' | 'announcement' | 'cta' | 'footer', ReactNode>> = {}

  try {
    const payload = await getPayload({ config })
    const settings = await resolveSiteSettings(payload)
    themeId = settings.themeId
    themeConfiguration = settings.themeConfiguration
    siteName = settings.siteName
    siteDescription = settings.siteDescription
    logoUrl = settings.logoUrl
    footerText = settings.footerText

    let host: string | null = null
    try {
      const headerList = await headers()
      host = headerList.get('host')
    } catch {}
    const resolvedSiteId = await publicSiteForHost(payload, host)

    // PERF-06: shared request-scoped publications loader (was an
    // inline copy of the same find in the layout, home page and
    // catch-all page). No site resolved → no publication, as the
    // previous `id: { exists: false }` where guaranteed.
    const publication = await loadPublicPublication(payload, resolvedSiteId)
    if (publication) {
      if (typeof publication.name === 'string' && publication.name.trim()) {
        siteName = publication.name.trim()
      }
      navigation = normalizeNavigation(publication.navigation)
      siteId =
        typeof publication.site === 'string'
          ? publication.site
          : (publication.site as { id?: string } | undefined)?.id
    } else if (resolvedSiteId) {
      siteId = resolvedSiteId
      try {
        const siteDoc = await payload.findByID({
          collection: 'sites',
          id: resolvedSiteId,
          depth: 0,
        })
        if (siteDoc?.name) siteName = siteDoc.name
      } catch {}
    }

    if (siteId) {
      const perSiteTheme = await requestTheme(payload, siteId)
      if (perSiteTheme) {
        themeConfiguration = perSiteTheme
        if (perSiteTheme.renderer) themeId = perSiteTheme.renderer
      }
    }

    if (siteId) {
      const regions = await payload.find({
        collection: 'page-layouts',
        where: {
          and: [
            { site: { equals: siteId } },
            { surface: { equals: 'global' } },
            { status: { equals: 'published' } },
            { visibility: { equals: 'public' } },
          ],
        },
        sort: '-updatedAt',
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
      for (const rawRegion of regions.docs as unknown as Array<Record<string, unknown>>) {
        if (!canRenderPublic(rawRegion)) continue
        const slot = rawRegion.slot
        if (slot !== 'header' && slot !== 'announcement' && slot !== 'cta' && slot !== 'footer')
          continue
        // A region can only be public from its immutable published snapshot. This
        // deliberately ignores current draft blocks and incompatible theme pins.
        const snapshot = rawRegion.publishedPresentation as
          | { version?: unknown; document?: PresentationDocument }
          | undefined
        const document = snapshot?.document
        if (
          snapshot?.version !== 1 ||
          !document ||
          document.version !== 1 ||
          document.siteId !== siteId ||
          document.theme.version !== resolveTheme(document.theme.id).version
        )
          continue
        const blocks = document.slots[slot] ?? []
        // The layout template renders its main slot. Re-homing this one already
        // validated global slot makes the region renderable without giving a
        // region document authority over page content or the shell itself.
        const regionDocument: PresentationDocument = {
          ...document,
          slots: { main: blocks },
        }
        if (!globalRegions[slot])
          globalRegions[slot] = renderPresentation(
            regionDocument,
            resolveTheme(document.theme.id),
            { responsivePolicy: themeConfiguration?.responsivePolicy },
          )
      }
    }
  } catch {
    // The public shell remains usable before first-run setup and during recovery.
  }

  const theme = resolveTheme(themeId)
  const StarterShell = shellRegistry[theme.globalRegions.header]
  const currentYear = new Date().getFullYear()

  return (
    <html
      lang="en"
      className={`${inter.variable} ${newsreader.variable} ${jetbrainsMono.variable}`}
    >
      <body
        data-theme={themeConfiguration?.id ?? theme.id}
        data-theme-version={themeConfiguration?.version ?? theme.version}
        style={{ ...themeStyle(theme), ...tokenStyle(themeConfiguration?.tokens ?? {}) }}
        className="min-h-screen flex flex-col font-sans antialiased"
      >
        <InviteBanner />
        <StarterShell
          globalHeader={globalRegions.header}
          globalAnnouncement={globalRegions.announcement}
          globalCta={globalRegions.cta}
          globalFooter={globalRegions.footer}
          consent={<ConsentManager siteId={siteId} />}
          siteName={siteName}
          siteDescription={siteDescription}
          logoUrl={logoUrl}
          footerText={footerText}
          navigation={navigation}
          year={currentYear}
        >
          {children}
        </StarterShell>
      </body>
    </html>
  )
}
