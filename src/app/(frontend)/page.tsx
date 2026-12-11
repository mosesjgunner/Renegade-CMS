import { notFound } from 'next/navigation'
import { PresentationSurface } from '@/modules/presentation/Surface'
import config from '@payload-config'
import { getPayload } from 'payload'
import Link from 'next/link'
import type { Metadata } from 'next'

import { canDiscoverPublic, canRenderPublic, type PublicState } from '@/modules/public/contracts'
import { PublicLayout } from '@/modules/public/PublicLayout'
import { hydratePublicLayoutRecord } from '@/modules/presentation/public-queries'
import { requestTheme } from '@/modules/presentation/request-theme'
import { resolveSiteSettings } from '@/modules/core/site-settings'
import { PlacedFeedSection } from '@/modules/community/components/PlacedFeedSection'
import { loadPublishedArticleByPath } from '@/modules/editorial/persistence'
import { EditorialArticleView } from '@/modules/editorial/ArticleView'

import {
  resolveDiscoveryDocument,
  discoveryToMetadata,
  serializeJsonLd,
} from '@/modules/public/discovery'
import { PublicExperiment } from '@/modules/experiences/PublicExperiment'
import { resolvePublicUrl } from '@/modules/public/semantic-url'
import { headers } from 'next/headers'
import { publicSiteForHost } from '@/modules/public/site-scope'
import { loadPublicPublication } from '@/modules/public/publications'
import { ComingSoonPage } from '@/modules/public/ComingSoonPage'
import { resolvePublicSiteAccess } from '@/modules/public/site-visibility'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const payload = await getPayload({ config })
  let host: string | null = null
  let requestHeaders: Headers | null = null
  try {
    requestHeaders = await headers()
    host = requestHeaders.get('host')
  } catch {}
  const siteId = await publicSiteForHost(payload, host)
  // A non-public site exposes only its name to anonymous visitors —
  // no discovery metadata for content behind the holding page.
  if (siteId && requestHeaders) {
    const access = await resolvePublicSiteAccess(payload, { siteId, headers: requestHeaders })
    if (!access.allowed) {
      return { title: access.siteName, robots: { index: false, follow: false } }
    }
  }
  const doc = await resolveDiscoveryDocument(payload, { path: '/', siteId: siteId || undefined })
  return discoveryToMetadata(doc)
}

export default async function HomePage() {
  const payload = await getPayload({ config })
  const settings = await resolveSiteSettings(payload)

  let host: string | null = null
  try {
    host = (await headers()).get('host')
  } catch {}
  const resolvedSiteId = await publicSiteForHost(payload, host)
  if (!resolvedSiteId) notFound()

  // Site visibility gate (UXI-06): a coming-soon/private site renders
  // only the holding page for anonymous visitors; no content queries
  // run past this point for them. Authorized staff preview normally.
  const siteAccess = await resolvePublicSiteAccess(payload, {
    siteId: resolvedSiteId,
    headers: await headers(),
  })
  if (!siteAccess.allowed) {
    return <ComingSoonPage siteName={siteAccess.siteName} visibility={siteAccess.visibility} />
  }

  const discoveryDoc = await resolveDiscoveryDocument(payload, {
    path: '/',
    siteId: resolvedSiteId || undefined,
  })
  const schema = (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(discoveryDoc.schema.jsonLd) }}
    />
  )

  // PERF-06: shared request-scoped publications loader (was an
  // inline copy of the same find in the layout, home page and
  // catch-all page). `resolvedSiteId` is always set here — the page
  // 404s above without one — so the loader's site-scoped query is the
  // branch the old inline `pubWhere` always took on this path.
  const publication = await loadPublicPublication(payload, resolvedSiteId)
  const siteId =
    typeof publication?.site === 'string'
      ? publication.site
      : ((publication?.site as { id?: string } | undefined)?.id ?? resolvedSiteId)

  // RC4-05: the admin-placed community feed. The component renders
  // nothing unless this site's admin placed the feed on the main
  // page — no placement, no section, the home page is untouched.
  const placedFeed = siteId ? <PlacedFeedSection payload={payload} siteId={siteId} /> : null

  // SITE-02 PX-02: the site's derived responsive policy for layout
  // rendering. requestTheme is React-cached, so this is the same
  // configuration the frontend layout resolved for this request.
  const themeConfiguration = siteId ? await requestTheme(payload, siteId) : null
  const responsivePolicy = themeConfiguration?.responsivePolicy

  // 1. Check configured homepageSelection mode
  const { mode, pageId, layoutId } = settings.homepageSelection

  if (mode === 'page' && pageId) {
    let editorial
    try {
      const pageDoc = (await payload.findByID({
        collection: 'content',
        id: pageId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Record<string, unknown>
      if (pageDoc?.canonicalPath) {
        editorial = await loadPublishedArticleByPath(payload, {
          siteId: siteId ?? '',
          path: String(pageDoc.canonicalPath),
        })
      }
    } catch {
      // Fall through if selected page is unpublished or not found
    }
    if (editorial) {
      return (
        <>
          {schema}
          <EditorialArticleView themeId={settings.themeId} article={editorial} />
          {placedFeed}
        </>
      )
    }
  }

  if (mode === 'layout' && layoutId) {
    let layoutToRender: (PublicState & Record<string, unknown>) | undefined
    try {
      const layoutDoc = (await payload.findByID({
        collection: 'page-layouts',
        id: layoutId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as (PublicState & Record<string, unknown>) | undefined
      if (
        layoutDoc &&
        (typeof layoutDoc.site === 'string'
          ? layoutDoc.site
          : (layoutDoc.site as { id?: string } | undefined)?.id) === siteId &&
        canRenderPublic(layoutDoc)
      ) {
        layoutToRender = layoutDoc
      }
    } catch {
      // Fall through if layout not found
    }
    if (layoutToRender) {
      return (
        <>
          {schema}
          <PublicLayout
            record={await hydratePublicLayoutRecord(payload, layoutToRender)}
            path="/"
            responsivePolicy={responsivePolicy}
          />
          {placedFeed}
        </>
      )
    }
  }

  // 2. Default: check if canonical content or layout exists for '/'
  if (siteId) {
    let rootPage
    try {
      rootPage = await loadPublishedArticleByPath(payload, { siteId, path: '/' })
    } catch {
      // No root content article
    }
    if (rootPage) {
      return (
        <>
          {schema}
          <EditorialArticleView themeId={settings.themeId} article={rootPage} />
          {placedFeed}
        </>
      )
    }

    const layouts = await payload.find({
      collection: 'page-layouts',
      where: { and: [{ site: { equals: siteId } }, { path: { equals: '/' } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const layout = layouts.docs[0] as unknown as (PublicState & Record<string, unknown>) | undefined
    if (layout && canRenderPublic(layout)) {
      return (
        <>
          {schema}
          <PublicLayout
            record={await hydratePublicLayoutRecord(payload, layout)}
            path="/"
            responsivePolicy={responsivePolicy}
          />
          {placedFeed}
        </>
      )
    }
  }

  // 3. First-party starter presentation: Hero + Recent Posts + Discovery
  const recentArticles = await payload.find({
    collection: 'content',
    where: {
      and: [
        ...(siteId ? [{ site: { equals: siteId } }] : []),
        { contentType: { equals: 'article' } },
        { status: { in: ['published', 'updated'] } },
        { visibility: { equals: 'public' } },
        { removeFromDiscovery: { not_equals: true } },
      ],
    } as never,
    limit: 6,
    sort: '-publishedAt',
    depth: 1,
    overrideAccess: true,
  })

  return (
    <PresentationSurface themeId={settings.themeId} surface="home">
      <>
        {schema}
        {placedFeed}
        <main className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-12 md:py-20">
          {/* Starter Hero */}
          <section className="text-center py-12 md:py-16 border-b border-stone-200 dark:border-stone-800">
            <h1 className="text-4xl sm:text-6xl font-black tracking-tight text-stone-950 dark:text-white font-display">
              {settings.siteName}
            </h1>
            {settings.siteDescription ? (
              <p className="mt-4 max-w-2xl mx-auto text-lg sm:text-xl text-stone-600 dark:text-stone-300">
                {settings.siteDescription}
              </p>
            ) : null}
            <div className="mt-8 flex items-center justify-center gap-4">
              <Link
                href="/articles"
                className="rounded-md bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white transition"
              >
                Browse Articles
              </Link>
              <Link
                href="/search"
                className="rounded-md border border-stone-300 bg-white px-5 py-2.5 text-sm font-semibold text-stone-700 shadow-sm hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800 transition"
              >
                Search
              </Link>
            </div>
          </section>
          <PublicExperiment siteId={siteId} />

          {/* Recent Articles */}
          <section className="py-12">
            <div className="flex items-center justify-between mb-8">
              <h2 className="text-2xl font-bold tracking-tight text-stone-900 dark:text-white">
                Recent Dispatches
              </h2>
              <Link
                href="/articles"
                className="text-sm font-semibold text-red-700 hover:underline dark:text-red-400"
              >
                View all →
              </Link>
            </div>

            {recentArticles.docs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-stone-300 p-12 text-center dark:border-stone-700">
                <p className="text-sm text-stone-600 dark:text-stone-400">
                  No articles published yet. Publish your first post in the admin center.
                </p>
              </div>
            ) : (
              <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
                {recentArticles.docs
                  .filter((record) =>
                    canDiscoverPublic({
                      ...record,
                      removeFromDiscovery: record.removeFromDiscovery === true,
                    }),
                  )
                  .map((articleDoc) => {
                    const article = articleDoc as unknown as Record<string, unknown>
                    const publishedDate =
                      typeof article.publishedAt === 'string' ? article.publishedAt : null
                    const slug = String(article.slug ?? '')
                    const articlePath = String(
                      article.canonicalPath || resolvePublicUrl({ kind: 'article', slug }),
                    )
                    const title = String(article.title ?? '')
                    const summary =
                      typeof article.summary === 'string'
                        ? article.summary
                        : typeof article.excerpt === 'string'
                          ? article.excerpt
                          : null
                    return (
                      <article
                        key={String(article.id)}
                        className="flex flex-col justify-between rounded-lg border border-stone-200 bg-white p-6 shadow-sm transition hover:shadow-md dark:border-stone-800 dark:bg-stone-900"
                      >
                        <div>
                          {publishedDate ? (
                            <time
                              dateTime={publishedDate}
                              className="text-xs text-stone-500 dark:text-stone-400"
                            >
                              {new Date(publishedDate).toLocaleDateString(undefined, {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })}
                            </time>
                          ) : null}
                          <h3 className="mt-2 text-xl font-bold tracking-tight text-stone-900 dark:text-white line-clamp-2">
                            <Link
                              href={articlePath}
                              className="hover:text-red-600 dark:hover:text-red-400 transition-colors"
                            >
                              {title}
                            </Link>
                          </h3>
                          {summary ? (
                            <p className="mt-3 text-sm text-stone-600 dark:text-stone-400 line-clamp-3">
                              {summary}
                            </p>
                          ) : null}
                        </div>
                        <div className="mt-6 pt-4 border-t border-stone-100 dark:border-stone-800">
                          <Link
                            href={articlePath}
                            className="text-xs font-semibold text-red-700 hover:underline dark:text-red-400"
                          >
                            Read story →
                          </Link>
                        </div>
                      </article>
                    )
                  })}
              </div>
            )}
          </section>
        </main>
      </>
    </PresentationSurface>
  )
}
