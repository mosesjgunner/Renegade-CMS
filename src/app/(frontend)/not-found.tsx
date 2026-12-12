import config from '@payload-config'
import { getPayload } from 'payload'
import Link from 'next/link'
import { headers as requestHeaders } from 'next/headers'

import { PresentationSurface } from '@/modules/presentation/Surface'
import { catalogSiteForHost } from '@/modules/commerce/site-scope'
import { canRenderPublic, type PublicState } from '@/modules/public/contracts'
import { isPublicPageLayout } from '@/modules/public/layout-visibility'
import { PublicLayout } from '@/modules/public/PublicLayout'
import { hydratePublicLayoutRecord } from '@/modules/presentation/public-queries'
import { requestTheme } from '@/modules/presentation/request-theme'

type PublicRecord = Record<string, unknown> & PublicState

/**
 * SITE-01 error pages (owner ruling, Dec 10 2026) as built by
 * SITE-02 PX-13: the 404 a visitor sees is the site's own published
 * page layout at the reserved path '/404' when the site has one —
 * starter kits ship a branded one, and the site owner edits it like
 * any other page. Resolution mirrors the canonical page route
 * (host -> site -> published public layout). ANY failure along the
 * way — no site for the host, no payload, no layout, an unpublished
 * layout — falls back to the fixed copy below, so a broken 404 page
 * can never take the 404 itself down with it.
 */
async function siteNotFoundLayout() {
  try {
    const payload = await getPayload({ config })
    const hdrs = await requestHeaders()
    const siteId = await catalogSiteForHost(payload, hdrs.get('host')).catch(() => null)
    if (!siteId) return null
    const layoutResult = await payload.find({
      collection: 'page-layouts',
      where: { and: [{ path: { equals: '/404' } }, { site: { equals: siteId } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    const layoutRecord = layoutResult.docs[0] as unknown as PublicRecord | undefined
    if (!layoutRecord) return null
    if (!canRenderPublic(layoutRecord) || !isPublicPageLayout(layoutRecord)) return null
    const themeConfiguration = await requestTheme(payload, siteId)
    return (
      <PublicLayout
        record={await hydratePublicLayoutRecord(payload, layoutRecord)}
        path="/404"
        responsivePolicy={themeConfiguration?.responsivePolicy}
      />
    )
  } catch {
    return null
  }
}

export default async function PublicNotFound() {
  const siteLayout = await siteNotFoundLayout()
  return (
    <>
      {/* not-found is a boundary, not a metadata-exporting page. React hoists this title. */}
      <title>Page not found</title>
      <PresentationSurface surface="404">
        {siteLayout ?? (
          <main className="mx-auto max-w-2xl px-6 py-24 text-center">
            <p className="text-sm font-semibold text-stone-600 dark:text-stone-400">404</p>
            <h1 className="mt-2 text-3xl font-bold">This published page was not found.</h1>
            <p className="mt-4 text-stone-600 dark:text-stone-300">
              It may be unpublished, scheduled, or no longer available.
            </p>
            <div className="mt-8 flex justify-center items-center gap-4">
              <Link
                href="/"
                className="rounded-md bg-stone-900 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white transition"
              >
                Return home
              </Link>
              <Link
                href="/search"
                className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold text-stone-700 shadow-sm hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800 transition"
              >
                Search site
              </Link>
            </div>
          </main>
        )}
      </PresentationSurface>
    </>
  )
}
