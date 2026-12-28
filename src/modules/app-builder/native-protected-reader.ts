import type { Payload } from 'payload'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { hasEntitlement } from '../commerce/subscription-service'
import { loadPublishedArticleByPath } from '../editorial/persistence'
import { canRenderPublic } from '../public/contracts'
import { resolveSiteSettings } from '../core/site-settings'
import {
  ReaderProtectedArticleSchema,
  projectSafeReaderBlocks,
  safeReaderPath,
} from './reader-contract'
import { readRequiredEntitlement } from './native-entitlement-policy'

/** Guarded reader adapter; private response is separate from public ETags and cache.
 * Only canonical unmetered grants qualify; no usage counters are consumed here. */
export async function nativeProtectedArticle(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  path: string,
) {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('articles') ||
    !spec.features.includes('membership') ||
    safeReaderPath(spec.origin, path) !== path ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return null
  const site = await resolveSiteSettings(payload, { includeTheme: false })
  if (site.launchState !== 'live' || site.canonicalOriginsBySite[spec.siteId] !== spec.origin)
    return null
  const get = async () => {
    const found = await payload.find({
      collection: 'content',
      where: {
        and: [
          { site: { equals: spec.siteId } },
          { contentType: { equals: 'article' } },
          { canonicalPath: { equals: path } },
          { status: { in: ['published', 'updated'] } },
          { visibility: { equals: 'public' } },
        ],
      },
      depth: 0,
      limit: 2,
      overrideAccess: true,
    })
    const content = found.docs.length === 1 ? found.docs[0] : null
    if (
      !content ||
      !canRenderPublic({
        ...content,
        removeFromDiscovery: content.removeFromDiscovery ?? undefined,
      })
    )
      return null
    const policy = readRequiredEntitlement(content.requiredEntitlement)
    return policy ? { content, policy } : null
  }
  const initial = await get()
  if (
    !initial ||
    !(await hasEntitlement(payload, {
      subjectId: actor.actorId,
      siteId: spec.siteId,
      ...initial.policy,
      unmetered: true,
    }))
  )
    return null
  const published = await loadPublishedArticleByPath(payload, { siteId: spec.siteId, path }).catch(
    () => null,
  )
  if (
    !published ||
    published.contentId !== initial.content.id ||
    published.siteId !== spec.siteId ||
    published.canonicalPath !== path ||
    published.contentType !== 'article'
  )
    return null
  const revision = published.discoveryPreloaded?.publishedRevision
  const family = published.discoveryPreloaded?.articleFamily
  const idOf = (x: unknown) =>
    typeof x === 'string' ? x : x && typeof x === 'object' && 'id' in x ? String(x.id) : ''
  if (
    !revision ||
    !family ||
    revision.immutable !== true ||
    idOf(revision.article) !== idOf(family.id) ||
    idOf(family.latestPublishedRevision) !== idOf(revision.id)
  )
    return null
  const policy = readRequiredEntitlement(published.requiredEntitlement)
  const latest = await get()
  if (
    !latest ||
    !policy ||
    initial.content.id !== latest.content.id ||
    initial.content.updatedAt !== latest.content.updatedAt ||
    JSON.stringify(policy) !== JSON.stringify(initial.policy) ||
    JSON.stringify(latest.policy) !== JSON.stringify(initial.policy) ||
    !(await checkNativeActor(payload, spec, actor)) ||
    !(await hasEntitlement(payload, {
      subjectId: actor.actorId,
      siteId: spec.siteId,
      ...policy,
      unmetered: true,
    }))
  )
    return null
  const body = projectSafeReaderBlocks(published.body)
  if (!body.blocks.length) return null
  const result = ReaderProtectedArticleSchema.safeParse({
    origin: spec.origin,
    kind: 'protected-article' as const,
    visibility: 'entitlement-restricted' as const,
    offlineAllowed: false as const,
    siteId: spec.siteId,
    appId: spec.appId,
    specRevision: spec.revision,
    resourceId: published.contentId,
    path,
    title: published.title.slice(0, 200),
    summary: (published.excerpt ?? '').slice(0, 2000),
    publishedRevision: idOf(revision.id),
    ...body,
  })
  return result.success ? result.data : null
}
