import { createHash } from 'node:crypto'
import type { Payload, Where } from 'payload'
import type { AppSpec } from './contracts'
import { canDiscoverPublic } from '../public/contracts'
import { resolveDiscoveryDocument } from '../public/discovery'
import { querySearchProjection } from '../public/search-projection'
import { canRenderPodcast } from '../media/publishing'
import { publicMedia } from '../media/workflow'
import {
  projectSafeReaderBlocks,
  ReaderArticleSchema,
  ReaderPodcastSchema,
  safeReaderPath,
} from './reader-contract'

type RecordShape = Record<string, unknown>
const idOf = (v: unknown) =>
  typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? String(v.id) : ''
const obj = (v: unknown): RecordShape | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as RecordShape) : null
const scope = (spec: AppSpec) => ({
  siteId: spec.siteId,
  appId: spec.appId,
  origin: spec.origin,
  revision: spec.revision,
})
const feature = (spec: AppSpec, key: 'articles' | 'podcasts') =>
  spec.audience === 'reader' && spec.features.includes(key)
const stableHash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Fetch live public content, then use exact immutable published revision.
 * Never fall back from an editorial family to its current draft, including
 * an incomplete/missing/corrupt latestPublishedRevision reference. */
export async function nativeReaderArticle(
  payload: Payload,
  spec: AppSpec,
  lookup: { id: string } | { path: string },
  now = new Date(),
) {
  if (!feature(spec, 'articles')) return null
  const predicate: Where | null =
    'id' in lookup
      ? uuid.test(lookup.id)
        ? { id: { equals: lookup.id } }
        : null
      : safeReaderPath(spec.origin, lookup.path) === lookup.path
        ? { canonicalPath: { equals: lookup.path } }
        : null
  if (!predicate) return null
  const found = await payload.find({
    collection: 'content',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { contentType: { equals: 'article' } },
        { status: { in: ['published', 'updated'] } },
        { visibility: { equals: 'public' } },
        predicate,
      ],
    },
    depth: 0,
    limit: 2,
    overrideAccess: true,
  })
  if (found.docs.length !== 1) return null
  const content = found.docs[0]
  if (content.requiredEntitlement != null) return null
  if (
    !canDiscoverPublic(
      { ...content, removeFromDiscovery: content.removeFromDiscovery === true },
      now,
    )
  )
    return null
  const document = await resolveDiscoveryDocument(payload, {
    collection: 'content',
    record: content as unknown as RecordShape,
    siteId: spec.siteId,
    path: String(content.canonicalPath),
  })
  if (!document.indexability.indexable || document.canonicalUrl !== document.publicUrl) return null
  const path = safeReaderPath(spec.origin, document.publicUrl)
  if (!path || path !== document.canonicalPath) return null
  // No catch-to-draft: a lookup error propagates as an opaque unavailable response.
  const families = await payload.find({
    collection: 'article-family-content',
    where: { content: { equals: content.id } },
    limit: 2,
    depth: 0,
    overrideAccess: true,
  })
  if (families.docs.length > 1) return null
  let raw: unknown, revisionId: string
  const family = families.docs[0]
  if (family) {
    revisionId = idOf(family.latestPublishedRevision)
    if (
      !revisionId ||
      !document.revisions.publishedRevisionId ||
      revisionId !== document.revisions.publishedRevisionId
    )
      return null
    const revision = await payload
      .findByID({ collection: 'revision-records', id: revisionId, depth: 0, overrideAccess: true })
      .catch(() => null)
    if (!revision || revision.immutable !== true || idOf(revision.article) !== String(family.id))
      return null
    const editorial = obj(revision.document)
    if (!editorial || editorial.format !== 'payload-lexical') return null
    raw = editorial.document
  } else {
    if (content.status !== 'published') return null
    raw = content.body
    revisionId = 'legacy-' + stableHash([content.title, content.body, content.updatedAt])
  }
  const projected = projectSafeReaderBlocks(raw)
  if (!projected.blocks.length) return null
  const parsed = ReaderArticleSchema.safeParse({
    ...scope(spec),
    kind: 'published-article',
    visibility: 'public',
    resourceId: String(content.id),
    path,
    title: document.title.value.slice(0, 200),
    summary: (document.description.value ?? '').slice(0, 2000),
    publishedRevision: revisionId,
    ...projected,
  })
  return parsed.success ? parsed.data : null
}

/** Reuse canonical search ranking, then refetch the live, same-site reader
 * document before returning compact results. No indexed draft or cached body. */
export async function nativeReaderSearch(
  payload: Payload,
  spec: AppSpec,
  query: string,
  page: number,
) {
  if (
    !feature(spec, 'articles') ||
    query.trim().length < 1 ||
    query.length > 120 ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100
  )
    return null
  const result = await querySearchProjection(payload, {
    siteId: spec.siteId,
    query,
    page,
    pageSize: 10,
    type: 'article',
  })
  const items = await Promise.all(
    result.hits
      .slice(0, 10)
      .map((hit) => nativeReaderArticle(payload, spec, { id: String(hit.id) })),
  )
  return {
    items: items.filter(Boolean).map((item) => ({
      resourceId: item!.resourceId,
      title: item!.title,
      summary: item!.summary,
      path: item!.path,
      publishedRevision: item!.publishedRevision,
    })),
    page,
    pageCount: result.pageCount,
  }
}

/** Public local audio only. Gated shows/episodes, foreign references, external
 * URLs and rights-denied audio never become native media locators. */
export async function nativeReaderPodcasts(payload: Payload, spec: AppSpec) {
  if (!feature(spec, 'podcasts')) return null
  const found = await payload.find({
    collection: 'podcast-episodes',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { status: { in: ['published', 'updated'] } },
        { membersOnly: { not_equals: true } },
      ],
    },
    limit: 20,
    depth: 2,
    sort: '-publishedAt',
    overrideAccess: true,
  })
  const items = await Promise.all(
    found.docs.map(async (raw) => {
      const episode = raw as unknown as RecordShape
      const show = obj(episode.show)
      if (
        !show ||
        idOf(show.site) !== spec.siteId ||
        show.feedVisibility !== 'public' ||
        show.requiredEntitlement ||
        episode.membersOnly ||
        !canRenderPodcast(show as never) ||
        !canRenderPodcast(episode as never)
      )
        return null
      const audioId = idOf(episode.audio)
      if (!uuid.test(audioId)) return null
      const audio = await publicMedia(payload, audioId)
      if (!audio || idOf(audio.site) !== spec.siteId || idOf(audio.id) !== audioId) return null
      const path = safeReaderPath(spec.origin, '/podcasts/episodes/' + String(episode.slug ?? ''))
      if (!path) return null
      const parsed = ReaderPodcastSchema.safeParse({
        ...scope(spec),
        kind: 'public-podcast',
        visibility: 'public',
        resourceId: String(episode.id),
        title: String(episode.title ?? '').slice(0, 200),
        path,
        audioPath: '/media/' + audioId,
        mimeType: audio.mimeType,
        sizeBytes: audio.sizeBytes,
      })
      return parsed.success ? parsed.data : null
    }),
  )
  return items.filter(Boolean)
}
export const readerEtag = (value: unknown) => '"' + stableHash(value) + '"'
