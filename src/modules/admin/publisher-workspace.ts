import type { CollectionSlug, PayloadRequest, Where } from 'payload'

import { resolveSiteSettings } from '@/modules/core/site-settings'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { canRenderPublic, type PublicState } from '@/modules/public/contracts'
import { normalizeSiteVisibility } from '@/modules/public/site-visibility'

const ROW_LIMIT = 5
export type Read<T> = { kind: 'ok'; value: T } | { kind: 'unavailable' }
type OptionalRead = Read<number> | { kind: 'disabled' }

export type WorkspaceContent = PublicState & {
  id: string
  title?: string
  updatedAt?: string
  canonicalPath?: string
  publication?: string
  requiredEntitlement?: unknown
  publicUrl?: string
}

type Schedule = {
  id: string
  article?: string
  title?: string
  contentId?: string
  scheduledFor?: string
  status?: string
}

async function read<T>(work: () => Promise<T>): Promise<Read<T>> {
  try {
    return { kind: 'ok', value: await work() }
  } catch {
    return { kind: 'unavailable' }
  }
}

function withSite(siteId: string, where: Where = {}, field = 'site'): Where {
  return { and: [{ [field]: { equals: siteId } }, where] }
}

export function workspacePublicUrl(row: WorkspaceContent, origin: string | undefined, now: Date) {
  if (!origin || !row.canonicalPath?.startsWith('/') || row.requiredEntitlement) return undefined
  if (!['published', 'updated'].includes(row.status ?? '') || !canRenderPublic(row, now))
    return undefined
  try {
    const host = new URL(origin)
    const target = new URL(row.canonicalPath, host)
    if (!['http:', 'https:'].includes(host.protocol) || target.origin !== host.origin)
      return undefined
    return target.href
  } catch {
    return undefined
  }
}

/** Bounded, request-scoped reads. The active-site cookie is a selector, never authority. */
export async function loadPublisherWorkspace(
  req: PayloadRequest,
  selectedSite?: string,
  now = new Date(),
) {
  const payload = req.payload
  const siteResult = await read(async () => {
    const grant = await resolveOperatorGrantContext(payload, req.user, req)
    if (!grant.authorized) return null
    const siteWhere: Where = grant.isGlobalOwner
      ? { lifecycle: { equals: 'active' } }
      : { and: [{ lifecycle: { equals: 'active' } }, { id: { in: grant.authorizedSiteIds } }] }
    const sites = await payload.find({
      collection: 'sites',
      where: siteWhere,
      limit: 1,
      depth: 0,

      pagination: false,
      select: { name: true, visibility: true },
      req,
      overrideAccess: false,
      ...(selectedSite ? { where: { and: [siteWhere, { id: { equals: selectedSite } }] } } : {}),
    })
    const site =
      sites.docs[0] ??
      (selectedSite
        ? (
            await payload.find({
              collection: 'sites',
              where: siteWhere,

              limit: 1,
              depth: 0,
              select: { name: true, visibility: true },
              req,
              overrideAccess: false,
            })
          ).docs[0]
        : undefined)
    return site ? { site, grant } : null
  })
  if (siteResult.kind !== 'ok') return { kind: 'unavailable' as const }
  if (!siteResult.value) return { kind: 'no-site' as const }
  const { site, grant } = siteResult.value
  const siteId = String(site.id)
  const staffCanConfigure = grant.isGlobalOwner
  const only = { siteId, req, overrideAccess: false as const }
  const contentSelect = {
    title: true,
    status: true,
    updatedAt: true,
    publishedAt: true,
    visibility: true,
    canonicalPath: true,
    publication: true,
    requiredEntitlement: true,
    retentionMode: true,
    retentionExpiresAt: true,
  }
  const content = (where: Where, sort: string, limit = ROW_LIMIT) =>
    read(async () => {
      const result = await payload.find({
        collection: 'content',
        where: withSite(only.siteId, where),
        sort,
        limit,
        depth: 0,
        select: contentSelect,
        req: only.req,
        overrideAccess: only.overrideAccess,
      } as never)
      return result.docs as WorkspaceContent[]
    })
  const scheduled = (status: string[], after?: string) =>
    read(async () => {
      const filter: Where = after
        ? { status: { in: status } }
        : {
            or: [
              { status: { in: status } },
              {
                and: [
                  { status: { equals: 'queued' } },
                  { scheduledFor: { less_than: now.toISOString() } },
                ],
              },
            ],
          }
      if (after) filter.scheduledFor = { greater_than_equal: after }
      const result = await payload.find({
        collection: 'scheduled-publish-jobs',
        where: withSite(siteId, filter, 'article.content.site'),
        sort: after ? 'scheduledFor' : '-scheduledFor',
        limit: ROW_LIMIT,
        depth: 0,
        select: { status: true, scheduledFor: true, article: true },
        req,
        overrideAccess: false,
      } as never)
      return result.docs as Schedule[]
    })
  const count = (collection: CollectionSlug, where: Where): Promise<OptionalRead> => {
    if (!payload.collections[collection]) return Promise.resolve({ kind: 'disabled' })
    return read(
      async () =>
        (
          await payload.count({
            collection,
            where: withSite(siteId, where),
            req,
            overrideAccess: false,
          })
        ).totalDocs,
    )
  }
  const homepage =
    staffCanConfigure && payload.collections['page-layouts']
      ? read(async () => {
          const result = await payload.find({
            collection: 'page-layouts',
            where: withSite(siteId, { path: { equals: '/' } }),
            sort: '-updatedAt',
            limit: 1,
            depth: 0,
            select: { status: true },
            req,
            overrideAccess: false,
          })
          return result.docs[0]?.id ?? null
        })
      : null
  const podcasts = payload.collections['podcast-shows']
    ? read(
        async () =>
          (
            await payload.find({
              collection: 'podcast-shows',
              where: withSite(siteId),
              sort: '-updatedAt',
              limit: 3,
              depth: 0,
              select: { title: true },
              req,
              overrideAccess: false,
            })
          ).docs,
      )
    : null
  const [
    drafts,
    mine,
    reviews,
    upcoming,
    failed,
    recent,
    sales,
    audience,
    community,
    merchant,
    merchantAll,
    home,
    podcastShows,
  ] = await Promise.all([
    content({ status: { in: ['draft', 'approved', 'rejected'] } }, '-updatedAt'),
    grant.user.member
      ? content(
          { status: { equals: 'draft' }, owner: { equals: grant.user.member } },
          '-updatedAt',
          1,
        )
      : Promise.resolve({ kind: 'ok' as const, value: [] as WorkspaceContent[] }),
    content({ status: { equals: 'review' } }, '-updatedAt'),
    scheduled(['queued', 'processing'], now.toISOString()),
    scheduled(['failed']),
    content({ status: { in: ['published', 'updated'] } }, '-publishedAt'),
    staffCanConfigure ? count('orders', { state: { equals: 'exception' } }) : null,
    staffCanConfigure ? count('subscribers', { status: { equals: 'pending' } }) : null,
    staffCanConfigure ? count('discussions', { moderationState: { equals: 'review' } }) : null,
    staffCanConfigure ? count('merchant-connections', { status: { equals: 'active' } }) : null,
    staffCanConfigure ? count('merchant-connections', {}) : null,
    homepage,
    podcasts,
  ])
  const jobs = [upcoming, failed].flatMap((result) => (result.kind === 'ok' ? result.value : []))
  const familyIds = [...new Set(jobs.flatMap((job) => (job.article ? [job.article] : [])))]
  if (familyIds.length) {
    const names = await read(async () => {
      const families = await payload.find({
        collection: 'article-family-content',
        where: withSite(siteId, { id: { in: familyIds } }, 'content.site'),
        limit: ROW_LIMIT * 2,
        depth: 0,
        select: { content: true },
        req,
        overrideAccess: false,
      })
      const contentIds = families.docs.flatMap((article) =>
        typeof article.content === 'string' ? [article.content] : [],
      )
      if (!contentIds.length) return
      const entries = await payload.find({
        collection: 'content',
        where: withSite(siteId, { id: { in: contentIds } }),
        limit: ROW_LIMIT * 2,
        depth: 0,
        select: { title: true },
        req,
        overrideAccess: false,
      })
      const byId = new Map(entries.docs.map((entry) => [String(entry.id), entry]))
      const byFamily = new Map(
        families.docs.map((article) => [String(article.id), String(article.content)]),
      )
      for (const job of jobs) {
        const entry = job.article ? byId.get(byFamily.get(job.article) ?? '') : undefined
        if (entry) {
          job.contentId = String(entry.id)
          job.title = entry.title
        }
      }
    })
    // A schedule can be reported even if its title lookup is temporarily unavailable.
    if (names.kind === 'unavailable') {
      for (const job of jobs) {
        delete job.contentId
        delete job.title
      }
    }
  }
  if (
    recent.kind === 'ok' &&
    recent.value.length &&
    normalizeSiteVisibility(site.visibility) === 'public'
  ) {
    const approvedPublications = await read(async () => {
      const ids = [
        ...new Set(recent.value.flatMap((row) => (row.publication ? [row.publication] : []))),
      ]
      if (!ids.length) return null
      const [settings, publications] = await Promise.all([
        resolveSiteSettings(payload, { includeTheme: false }),
        payload.find({
          collection: 'publications',
          where: withSite(siteId, {
            id: { in: ids },
            visibility: { equals: 'public' },
            status: { equals: 'active' },
          }),
          limit: ROW_LIMIT,
          depth: 0,
          req,
          overrideAccess: false,
          select: { status: true },
        }),
      ])
      return {
        origin: settings.canonicalOriginsBySite[siteId],
        ids: new Set(publications.docs.map((doc) => String(doc.id))),
      }
    })
    if (approvedPublications.kind === 'ok' && approvedPublications.value) {
      const { origin, ids } = approvedPublications.value
      recent.value = recent.value.map((row) => ({
        ...row,
        publicUrl:
          row.publication && ids.has(row.publication)
            ? workspacePublicUrl(row, origin, now)
            : undefined,
      }))
    }
  }
  return {
    kind: 'ready' as const,
    site,
    staffCanConfigure,
    drafts,
    mine,
    reviews,
    upcoming,
    failed,
    recent,
    sales,
    audience,
    community,
    merchant,
    merchantAll,
    home,
    podcastShows,
  }
}
