import { extractPlainText } from '@/modules/editorial/presentation'
import { publicExternalVideo } from '@/modules/creator-studio/external-video'
import { ExternalVideoPlayer } from '@/modules/creator-studio/ExternalVideoPlayer'
import {
  archivePageNumber,
  paginateArchive,
  ArchivePagination,
} from '@/modules/public/archive-pagination'
import { loadContentArchive, ContentArchiveLinks } from '@/modules/public/content-archives'
import { publicTimelineEntries } from '@/modules/events/timeline'
import { EventRsvpControls } from '@/modules/events/EventRsvpControls'
import { EventRsvpRoster } from '@/modules/events/EventRsvpRoster'
import { loadPublicHierarchy, publicContentHierarchyTrail } from '@/modules/public/hierarchy'
import { HierarchyView, HierarchyBreadcrumbs } from '@/modules/public/HierarchyView'
import config from '@payload-config'
import { getPayload } from 'payload'
import Link from 'next/link'
import { notFound, permanentRedirect, redirect } from 'next/navigation'
import { headers as requestHeaders } from 'next/headers'

import { canDiscoverPublic, canRenderPublic, type PublicState } from '@/modules/public/contracts'
import { isPublicPageLayout } from '@/modules/public/layout-visibility'
import type { Metadata } from 'next'
import {
  discoveryToMetadata,
  resolveDiscoveryDocument,
  resolveRedirectForSite,
  serializeJsonLd,
  type RedirectRule,
} from '@/modules/public/discovery'
import { PublicLayout } from '@/modules/public/PublicLayout'
import { lookupPortfolio } from '@/modules/creator-studio/portfolio-public'
import { PortfolioView, portfolioMetadata } from '@/modules/creator-studio/PortfolioView'
import { SubmissionTargetLink } from '@/modules/creator-studio/SubmissionTargetLink'
import { hydratePublicLayoutRecord } from '@/modules/presentation/public-queries'
import { requestTheme } from '@/modules/presentation/request-theme'
import { PublicForm } from '@/modules/audience/PublicForm'
import { loadPublicForm } from '@/modules/audience/form-runtime'
import { BookReader, isReleasedChapter, relatedId } from '@/modules/media/books'
import { EditorialArticleView } from '@/modules/editorial/ArticleView'
import { loadPublishedArticleByPath } from '@/modules/editorial/persistence'
import { findIfRegistered, registeredOnly } from '@/modules/public/registered-collections'
import { resolveSiteSettings } from '@/modules/core/site-settings'
import { CommentSection } from '@/modules/community/components/CommentSection'
import { attachedDiscussionComments as getPublicSsrComments } from '@/modules/community/discussion-operations'
import { ProductDetail } from '@/modules/commerce/ProductView'
import { catalogSiteForHost } from '@/modules/commerce/site-scope'
import { hasEntitlement } from '@/modules/commerce/subscription-service'
import { currentMember, readMemberSession } from '@/modules/identity/member-identity'
import { canReadEvent } from '@/modules/events/public'
import { isSafeSemanticRequestPath } from '@/modules/public/semantic-url'
import { ComingSoonPage } from '@/modules/public/ComingSoonPage'
import { ShareButton } from '@/modules/public/ShareButton'
import { isShareablePublic } from '@/modules/public/share'
import { loadPublicPublication } from '@/modules/public/publications'
import { resolvePublicSiteAccess } from '@/modules/public/site-visibility'

type Args = {
  params: Promise<{ path: string[] }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}
type PublicRecord = PublicState & Record<string, unknown>

const candidates = [
  'content',
  'books',
  'events',
  'timelines',
  'albums',
  'discussions',
  'products',
  'topics',
] as const

function label(record: PublicRecord): string {
  return String(record.title ?? record.name ?? record.displayName ?? 'Publication')
}

function kind(
  collection: (typeof candidates)[number],
): 'article' | 'event' | 'timeline' | 'album' | 'forum' | 'product' | 'topic' {
  if (collection === 'events') return 'event'
  if (collection === 'timelines') return 'timeline'
  if (collection === 'albums') return 'album'
  if (collection === 'discussions') return 'forum'
  if (collection === 'topics') return 'topic'
  return 'article'
}

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const path = `/${(await params).path.join('/')}`
  if (!isSafeSemanticRequestPath(path)) return { robots: { index: false, follow: false } }
  try {
    const payload = await getPayload({ config })
    const hdrs = await requestHeaders()
    const siteId = await catalogSiteForHost(payload, hdrs.get('host'))
    if (siteId) {
      const access = await resolvePublicSiteAccess(payload, { siteId, headers: hdrs })
      if (!access.allowed)
        return { title: access.siteName, robots: { index: false, follow: false } }
      const portfolio = await lookupPortfolio(payload, path, siteId, hdrs)
      if (portfolio.found)
        return portfolio.page
          ? portfolioMetadata(payload, portfolio.page, access.visibility === 'public')
          : { robots: { index: false, follow: false } }
    }
    if (siteId && /^\/(authors|tags)\//.test(path)) {
      const archive = await loadContentArchive(payload, siteId, path)
      if (!archive) return { robots: { index: false, follow: false } }
      const settings = await resolveSiteSettings(payload)
      return {
        title: archive.title,
        alternates: {
          canonical: new URL(
            path,
            settings.canonicalOriginsBySite[siteId] || settings.canonicalOrigin,
          ).toString(),
        },
        robots: {
          index: settings.indexingMode !== 'noindex' && settings.launchState === 'live',
          follow: true,
        },
      }
    }
    const discovery = await resolveDiscoveryDocument(payload, { path, siteId })
    return discoveryToMetadata(discovery)
  } catch {
    /* safe noindex fallback during recovery */
  }
  return { robots: { index: false, follow: false } }
}

export default async function CanonicalPublicPage({ params, searchParams }: Args) {
  const path = `/${(await params).path.join('/')}`
  if (!isSafeSemanticRequestPath(path)) notFound()
  const query = new URLSearchParams(
    Object.entries((await searchParams) ?? {}).flatMap(([key, value]) =>
      Array.isArray(value)
        ? value.map((entry) => [key, entry])
        : value === undefined
          ? []
          : [[key, value]],
    ),
  ).toString()
  const payload = await getPayload({ config })
  const siteId = await catalogSiteForHost(payload, (await requestHeaders()).get('host')).catch(
    () => null,
  )
  if (!siteId) notFound()

  // Site visibility gate (UXI-06): anonymous visitors to a
  // coming-soon/private site get the holding page for every path —
  // no canonical record, layout, form, or archive is loaded for them.
  const siteAccess = await resolvePublicSiteAccess(payload, {
    siteId,
    headers: await requestHeaders(),
  })
  if (!siteAccess.allowed) {
    return <ComingSoonPage siteName={siteAccess.siteName} visibility={siteAccess.visibility} />
  }

  // PERF-06: shared request-scoped publications loader (was an
  // inline copy of the same find in the layout, home page and this
  // page).
  const publication = await loadPublicPublication(payload, siteId)
  if (!publication) notFound()

  const { resolution, matchedRules } = await resolveRedirectForSite(
    payload,
    siteId,
    path,
    query ? `?${query}` : '',
  )
  if (resolution && 'target' in resolution) {
    // Best-effort telemetry must not make a redirect unavailable.
    await Promise.all(
      matchedRules.map((matched) =>
        payload.update({
          collection: 'public-redirects',
          id: matched.rule.id,
          data: {
            hitCount: matched.hitCount + 1,
            lastHitAt: new Date().toISOString(),
          },
          overrideAccess: true,
        } as never),
      ),
    ).catch(() => undefined)

    // Add additional redirect metadata for analytics
    try {
      const reqHeaders = await (await import('next/headers')).headers()
      const userAgent = reqHeaders.get('user-agent') ?? 'unknown'
      const referer = reqHeaders.get('referer') ?? 'direct'

      // Log redirect event for analytics (in a real implementation, this would go to an analytics service)
      console.log('Redirect event:', {
        from: path,
        to: resolution.target,
        statusCode: resolution.statusCode,
        userAgent,
        referer,
        timestamp: new Date().toISOString(),
      })
    } catch {
      // Ignore analytics logging errors
    }

    if (resolution.statusCode === 301 || resolution.statusCode === 308)
      permanentRedirect(resolution.target)
    redirect(resolution.target)
  }
  if (resolution) notFound()

  const formResult = await findIfRegistered(payload, {
    collection: 'form-definitions',
    where: { and: [{ publicPath: { equals: path } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 1,
    overrideAccess: true,
  } as never)
  const form = formResult.docs[0] as unknown as {
    id: string
    name: string
    title?: string
    copy?: string
    visibility: string
  }
  if (form) {
    const loaded = await loadPublicForm(payload, form.id, siteId)
    if (!loaded) notFound()
    return (
      <main className="max-w-xl mx-auto px-6 py-20">
        <section className="surface-card p-8 space-y-6">
          <h1 className="text-3xl font-bold">{form.title || form.name}</h1>
          {form.copy ? <p className="text-stone-700">{form.copy}</p> : null}
          <PublicForm
            formId={form.id}
            fields={loaded.snapshot.fields}
            consentText={loaded.snapshot.consentText}
          />
        </section>
      </main>
    )
  }

  const layoutResult = await payload.find({
    collection: 'page-layouts',
    where: { and: [{ path: { equals: path } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const layoutRecord = layoutResult.docs[0] as unknown as PublicRecord | undefined
  if (layoutRecord) {
    if (!canRenderPublic(layoutRecord) || !isPublicPageLayout(layoutRecord)) notFound()
    const discovery = await resolveDiscoveryDocument(payload, { path, siteId })
    // SITE-02 PX-02: derived responsive policy for this site (requestTheme
    // is React-cached — the same configuration the frontend layout used).
    const themeConfiguration = await requestTheme(payload, siteId)
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd(discovery.schema.jsonLd),
          }}
        />
        <PublicLayout
          record={await hydratePublicLayoutRecord(payload, layoutRecord)}
          path={path}
          responsivePolicy={themeConfiguration?.responsivePolicy}
        />
      </>
    )
  }

  let editorialArticle: Awaited<ReturnType<typeof loadPublishedArticleByPath>> | undefined
  try {
    editorialArticle = await loadPublishedArticleByPath(payload, { siteId, path })
  } catch {
    // Continue to non-editorial canonical collections below.
  }
  if (editorialArticle) {
    const required = editorialArticle.requiredEntitlement as {
      resource?: string
      capability?: string
      scope?: string
    } | null
    if (required?.resource && required.capability) {
      const memberId = await currentMember(
        payload as never,
        readMemberSession(await requestHeaders()),
      )
      if (
        !memberId ||
        !(await hasEntitlement(payload as never, {
          subjectId: memberId,
          siteId,
          resource: required.resource,
          capability: required.capability,
          ...(required.scope ? { scope: required.scope } : {}),
        }))
      )
        notFound()
    }
    const settings = await resolveSiteSettings(payload)
    // PERF-06 (F7): thread the article family / published revision the
    // presentation bundle already loaded into discovery via its
    // preloaded inputs, instead of letting discovery re-read both.
    const discovery = await resolveDiscoveryDocument(payload, {
      path,
      siteId,
      preloadedArticleFamily: editorialArticle.discoveryPreloaded?.articleFamily,
      preloadedPublishedRevision: editorialArticle.discoveryPreloaded?.publishedRevision,
    })
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd(discovery.schema.jsonLd),
          }}
        />
        <HierarchyBreadcrumbs
          trail={await publicContentHierarchyTrail(payload, siteId, editorialArticle.contentId)}
        />
        <EditorialArticleView themeId={settings.themeId} article={editorialArticle} />
        <div className="mx-auto max-w-4xl px-6 pb-8">
          <ShareButton title={editorialArticle.title} path={editorialArticle.canonicalPath} />
        </div>
        <ContentArchiveLinks payload={payload} contentId={editorialArticle.contentId} />
        <SubmissionTargetLink
          payload={payload}
          siteId={siteId}
          target={`content:${editorialArticle.contentId}`}
        />
        {editorialArticle.contentType === 'article' ? (
          <section aria-label="Article discussion" className="mx-auto max-w-4xl px-6 pb-16">
            <CommentSection
              attachedToId={editorialArticle.contentId}
              attachedToCollection="content"
              canonicalPath={editorialArticle.canonicalPath}
              title={editorialArticle.title}
              siteId={editorialArticle.siteId}
              commentsPolicy={editorialArticle.commentsPolicy}
              initialComments={await getPublicSsrComments(payload, {
                canonicalContentId: editorialArticle.contentId,
                siteId: editorialArticle.siteId,
                contentStatus: editorialArticle.status,
                isIndexable: Boolean(discovery.indexability.indexable),
              })}
            />
          </section>
        ) : null}
      </>
    )
  }

  const archive = await loadContentArchive(payload, siteId, path)
  if (archive) {
    const page = archivePageNumber(new URLSearchParams(query).get('page'))
    if (page === null) notFound()
    const result = paginateArchive(archive.articles, page)
    if (!result.valid) notFound()
    return (
      <main className="mx-auto max-w-4xl px-6 py-12 space-y-6">
        <nav aria-label="Breadcrumb">
          <Link href="/">Home</Link> / <Link href="/articles">Articles</Link>
        </nav>
        <h1 className="text-4xl font-bold">{archive.title}</h1>
        <ul className="space-y-4">
          {result.docs.map((article) => (
            <li key={article.id}>
              <Link href={String(article.canonicalPath)}>{article.title}</Link>
            </li>
          ))}
        </ul>
        <ArchivePagination path={path} page={page} totalPages={result.totalPages} />
      </main>
    )
  }

  const bookResult = await findIfRegistered(payload, {
    collection: 'books',
    where: { and: [{ site: { equals: siteId } }, { canonicalPath: { equals: path } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const book = bookResult.docs[0] as unknown as PublicRecord | undefined
  if (book && canRenderPublic(book)) {
    const chapters = (
      await payload.find({
        collection: 'book-chapters',
        where: { book: { equals: String(book.id) } },
        limit: 500,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs as unknown as PublicRecord[]
    const discovery = await resolveDiscoveryDocument(payload, {
      collection: 'books',
      path,
      siteId,
    })
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
        />
        <BookReader book={book} chapters={chapters} />
      </>
    )
  }

  const portfolio = await lookupPortfolio(payload, path, siteId, await requestHeaders())
  if (portfolio.found) {
    if (!portfolio.page) notFound()
    if (
      portfolio.page.doc.portfolioPublished ||
      !('kind' in portfolio.page.doc) ||
      !portfolio.page.doc.category ||
      portfolio.page.draft.visibility !== 'public'
    ) {
      return (
        <PortfolioView
          payload={payload}
          page={portfolio.page}
          siteIsPublic={siteAccess.visibility === 'public'}
        />
      )
    }
  }

  const hierarchy = await loadPublicHierarchy(payload, siteId)
  const sectionNode = hierarchy.sections.find((item) => item.path === path)
  if (sectionNode) {
    const discovery = await resolveDiscoveryDocument(payload, {
      collection: 'sections',
      path,
      siteId,
    })
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
        />
        <HierarchyView
          page={new URLSearchParams(query).get('page')}
          graph={hierarchy}
          kind="section"
          node={sectionNode}
        />
      </>
    )
  }
  const categoryNode = hierarchy.categories.find((item) => item.path === path)
  if (categoryNode) {
    const discovery = await resolveDiscoveryDocument(payload, {
      collection: 'categories',
      path,
      siteId,
    })
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
        />
        <HierarchyView
          page={new URLSearchParams(query).get('page')}
          graph={hierarchy}
          kind="category"
          node={categoryNode}
        />
      </>
    )
  }
  const collectionNode = hierarchy.collections.find((item) => item.path === path && item.category)
  if (collectionNode) {
    const discovery = await resolveDiscoveryDocument(payload, {
      collection: 'albums',
      path,
      siteId,
    })
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
        />
        <HierarchyView
          page={new URLSearchParams(query).get('page')}
          graph={hierarchy}
          kind="collection"
          node={collectionNode}
        >
          {portfolio.page &&
          (portfolio.page.draft.cover ||
            portfolio.page.draft.sections.some((section) => section.blocks.length > 0)) ? (
            <PortfolioView payload={payload} page={portfolio.page} embedded />
          ) : null}
        </HierarchyView>
      </>
    )
  }

  for (const taxonomyCollection of ['topics'] as const) {
    const topicResult = await findIfRegistered(payload, {
      collection: taxonomyCollection,
      where: { and: [{ canonicalPath: { equals: path } }, { site: { equals: siteId } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    const topic = topicResult.docs[0] as unknown as PublicRecord | undefined
    if (topic) {
      const articles = await payload.find({
        collection: 'content',
        where: {
          and: [
            { site: { equals: siteId } },
            { [taxonomyCollection]: { contains: String(topic.id) } },
            { status: { in: ['published', 'updated'] } },
            { removeFromDiscovery: { not_equals: true } },
          ],
        } as never,
        sort: '-publishedAt',
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      } as never)
      const publicArticles = (articles.docs as unknown as PublicRecord[]).filter(
        (article) =>
          canDiscoverPublic(article) && !article.requiredEntitlement && !article.seoNoIndex,
      )
      if (!publicArticles.length) notFound()
      const page = archivePageNumber(new URLSearchParams(query).get('page'))
      if (page === null) notFound()
      const result = paginateArchive(publicArticles, page)
      if (!result.valid) notFound()
      const discovery = await resolveDiscoveryDocument(payload, {
        collection: taxonomyCollection,
        record: { ...topic, status: 'published', visibility: 'public' },
        path,
        siteId,
      })
      return (
        <main className="mx-auto max-w-4xl space-y-8 px-6 py-12">
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
          />
          <header className="space-y-3">
            <p className="text-sm text-stone-500">Topic</p>
            <h1 className="text-4xl font-bold">{String(topic.name)}</h1>
            {typeof topic.description === 'string' ? <p>{topic.description}</p> : null}
          </header>
          <ul className="space-y-5">
            {result.docs.map((article) => (
              <li key={String(article.id)} className="surface-card p-5">
                <h2 className="text-xl font-semibold">
                  <Link href={String(article.canonicalPath)}>{label(article)}</Link>
                </h2>
                {typeof article.summary === 'string' ? <p>{article.summary}</p> : null}
              </li>
            ))}
          </ul>
          <ArchivePagination path={path} page={page} totalPages={result.totalPages} />
        </main>
      )
    }
  }
  const chapterResult = await findIfRegistered(payload, {
    collection: 'book-chapters',
    where: { canonicalPath: { equals: path } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const chapter = chapterResult.docs[0] as unknown as PublicRecord | undefined
  if (chapter && isReleasedChapter(chapter)) {
    const chapterBook = (await payload.findByID({
      collection: 'books',
      id: relatedId(chapter.book),
      depth: 0,
      overrideAccess: true,
    } as never)) as unknown as PublicRecord
    if (!chapterBook || relatedId(chapterBook.site) !== siteId || !canRenderPublic(chapterBook))
      notFound()
    const chapters = (
      await payload.find({
        collection: 'book-chapters',
        where: { book: { equals: String(chapterBook.id) } },
        limit: 500,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs as unknown as PublicRecord[]
    const articleResult = relatedId(chapter.content)
      ? await payload.find({
          collection: 'article-family-content',
          where: { content: { equals: relatedId(chapter.content) } },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        } as never)
      : { docs: [] }
    return (
      <BookReader
        book={chapterBook}
        chapter={chapter}
        chapters={chapters}
        article={(articleResult.docs[0] ?? null) as unknown as PublicRecord | null}
      />
    )
  }

  for (const collection of registeredOnly(payload, candidates)) {
    const result = await payload.find({
      collection,
      where: { and: [{ canonicalPath: { equals: path } }, { site: { equals: siteId } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    const record = result.docs[0] as unknown as PublicRecord | undefined
    if (!record) continue
    if (collection === 'products' && record.state !== 'published') notFound()
    if (!canRenderPublic(record)) notFound()
    if (collection === 'events' && !(await canReadEvent(payload, record, siteId))) notFound()

    if (collection === 'timelines') {
      const entries = await publicTimelineEntries(payload, record, siteId)
      const discovery = await resolveDiscoveryDocument(payload, {
        collection: 'timelines',
        path,
        siteId,
      })
      return (
        <main className="mx-auto max-w-4xl px-6 py-12 space-y-6">
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
          />
          <h1>{label(record)}</h1>
          {typeof record.summary === 'string' ? <p>{record.summary}</p> : null}
          {entries.length ? (
            <ol className="space-y-6">
              {entries.map((entry) => (
                <li key={String(entry.id)}>
                  <h2>
                    <Link href={String(entry.canonicalPath)}>{String(entry.title)}</Link>
                  </h2>
                  <time dateTime={String(entry.startsAt)}>
                    {new Intl.DateTimeFormat('en-US', {
                      dateStyle: 'full',
                      timeStyle: 'short',
                      timeZone: String(entry.timeZone ?? 'UTC'),
                    }).format(new Date(String(entry.startsAt)))}
                  </time>
                  {entry.summary ? <p>{String(entry.summary)}</p> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p>No public events are available in this timeline.</p>
          )}
        </main>
      )
    }
    const external =
      collection === 'content' &&
      record.contentType === 'video' &&
      record.visibility === 'public' &&
      !record.requiredEntitlement
        ? await publicExternalVideo(payload, siteId, String(record.id))
        : null
    const name = external?.available ? external.title || label(record) : label(record)
    let articleBody: string | null = null
    if (external) articleBody = extractPlainText(record.body)
    if (collection === 'content' && !external) {
      const articleResult = await payload.find({
        collection: 'article-family-content',
        where: { content: { equals: String(record.id) } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      const projection = (
        articleResult.docs[0] as unknown as { plainTextProjection?: string } | undefined
      )?.plainTextProjection
      if (typeof projection === 'string' && projection) {
        articleBody = projection
      }
    }
    const discovery = await resolveDiscoveryDocument(payload, {
      path,
      record: record as Record<string, unknown>,
      collection,
    })
    if (collection === 'products') {
      return (
        <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 md:py-16 space-y-8">
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
          />
          <ProductDetail product={record} />
          {isShareablePublic(record) ? <ShareButton title={name} path={path} /> : null}
        </main>
      )
    }
    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12 md:py-16 space-y-8">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(discovery.schema.jsonLd) }}
        />
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-2 text-xs font-semibold text-stone-500"
        >
          <Link href="/" className="hover:text-red-600 transition-colors">
            Home
          </Link>
          <span>/</span>
          <span className="badge badge-neutral">{kind(collection)}</span>
          <span>/</span>
          <span aria-current="page" className="text-stone-900 dark:text-stone-100">
            {name}
          </span>
        </nav>
        <article className="surface-card p-8 sm:p-10 space-y-6">
          <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-stone-950 dark:text-stone-50 font-display">
            {name}
          </h1>
          {external?.available ? (
            <ExternalVideoPlayer
              provider={external.provider}
              url={external.url}
              title={external.title || name}
            />
          ) : external ? (
            <p>This video is unavailable.</p>
          ) : null}
          {typeof record.summary === 'string' ? (
            <p className="text-lg sm:text-xl text-stone-600 dark:text-stone-300 font-display italic leading-relaxed">
              {record.summary}
            </p>
          ) : null}
          {articleBody ? (
            <div className="prose dark:prose-invert max-w-none text-base sm:text-lg leading-relaxed text-stone-800 dark:text-stone-200 whitespace-pre-line">
              {articleBody}
            </div>
          ) : typeof record.description === 'string' ? (
            <div className="prose dark:prose-invert max-w-none text-base sm:text-lg leading-relaxed text-stone-800 dark:text-stone-200">
              {record.description}
            </div>
          ) : null}
          {collection === 'events' && typeof record.startsAt === 'string' ? (
            <section aria-label="Event details" className="border-t pt-5 space-y-2">
              <h2>Event details</h2>
              <p>
                <time dateTime={record.startsAt}>
                  Starts{' '}
                  {new Intl.DateTimeFormat(undefined, {
                    dateStyle: 'full',
                    timeStyle: record.allDay ? undefined : 'short',
                    timeZone: String(record.timeZone ?? 'UTC'),
                  }).format(new Date(record.startsAt))}
                </time>{' '}
                · {String(record.timeZone ?? 'UTC')}
              </p>
              {typeof record.endsAt === 'string' ? (
                <p>
                  <time dateTime={record.endsAt}>
                    Ends{' '}
                    {new Intl.DateTimeFormat(undefined, {
                      dateStyle: 'full',
                      timeStyle: record.allDay ? undefined : 'short',
                      timeZone: String(record.timeZone ?? 'UTC'),
                    }).format(new Date(record.endsAt))}
                  </time>
                </p>
              ) : null}
              {typeof record.venueName === 'string' ? (
                <p>
                  {record.venueName}
                  {typeof record.venueAddress === 'string' ? ` — ${record.venueAddress}` : ''}
                </p>
              ) : null}
              {typeof record.onlineUrl === 'string' ? (
                <p>
                  <a href={record.onlineUrl}>Join online</a>
                </p>
              ) : null}
              {typeof record.organizerName === 'string' ? (
                <p>Organizer: {record.organizerName}</p>
              ) : null}
              {typeof record.registrationUrl === 'string' ? (
                <p>
                  <a href={record.registrationUrl}>Register</a>
                </p>
              ) : null}
              <EventRsvpControls eventId={String(record.id)} />
              <EventRsvpRoster eventId={String(record.id)} />
              <p>
                <a href={`/events/${record.slug}/ics`}>Add to calendar (ICS)</a>
              </p>
            </section>
          ) : null}
        </article>
        {isShareablePublic(record) ? <ShareButton title={name} path={path} /> : null}
        {collection === 'content' || collection === 'albums' ? (
          <SubmissionTargetLink
            payload={payload}
            siteId={siteId}
            target={`${collection === 'albums' ? 'gallery' : 'content'}:${String(record.id)}`}
          />
        ) : null}
        {collection === 'content' ? (
          <CommentSection
            attachedToId={String(record.id)}
            attachedToCollection={collection === 'content' ? 'content' : 'content'}
            canonicalPath={path}
            title={name}
            siteId={
              typeof record.site === 'string'
                ? record.site
                : String((record.site as { id?: string })?.id ?? 'default')
            }
            initialComments={await getPublicSsrComments(payload, {
              canonicalContentId: String(record.id),
              siteId:
                typeof record.site === 'string'
                  ? record.site
                  : String((record.site as { id?: string })?.id ?? ''),
              contentStatus: String(record.status ?? record._status ?? 'published'),
              isIndexable: Boolean(discovery.indexability.indexable),
            })}
          />
        ) : null}
      </main>
    )
  }
  notFound()
}
