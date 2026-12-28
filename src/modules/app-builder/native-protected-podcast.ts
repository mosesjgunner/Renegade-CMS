import { createHash } from 'node:crypto'
import type { Payload } from 'payload'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { hasEntitlement } from '../commerce/subscription-service'
import { episodeIsMembersOnly, podcastEntitlementForShow } from '../podcast-studio/member-feeds'
import { canRenderPodcast } from '../media/publishing'
import { mediaRightsIssue, resolveMediaBlob, type DamMetadata } from '../media/workflow'
import { mediaStorage } from '../media/storage'
import { parseByteRange } from '../media/range-serving'
import { loadConfig } from '../core/config'
import { resolveSiteSettings } from '../core/site-settings'
import { readRequiredEntitlement } from './native-entitlement-policy'

const idOf = (x: unknown) =>
  typeof x === 'string' ? x : x && typeof x === 'object' && 'id' in x ? String(x.id) : ''
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const audioTypes = ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav']
const headers = {
  'Cache-Control': 'private, no-store',
  Vary: 'Authorization',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
const denied = () => new Response(null, { status: 404, headers })

async function podcastAuthority(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('podcasts') ||
    !spec.features.includes('membership')
  )
    return false
  if (!(await checkNativeActor(payload, spec, actor))) return false
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  return (
    settings.launchState === 'live' && settings.canonicalOriginsBySite[spec.siteId] === spec.origin
  )
}
async function resolveProtectedEpisode(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  episodeId: string,
) {
  if (!uuid.test(episodeId) || !(await podcastAuthority(payload, spec, actor))) return null
  const episode = await payload
    .findByID({ collection: 'podcast-episodes', id: episodeId, depth: 1, overrideAccess: true })
    .catch(() => null)
  if (
    !episode ||
    idOf(episode.site) !== spec.siteId ||
    !['published', 'updated'].includes(episode.status ?? '') ||
    !canRenderPodcast(episode as never)
  )
    return null
  const showId = idOf(episode.show)
  if (!uuid.test(showId)) return null
  const show = await payload
    .findByID({ collection: 'podcast-shows', id: showId, depth: 1, overrideAccess: true })
    .catch(() => null)
  if (
    !show ||
    idOf(show.site) !== spec.siteId ||
    !['published', 'updated'].includes(show.status ?? '') ||
    !['public', 'members'].includes(show.feedVisibility ?? '') ||
    !canRenderPodcast(show as never) ||
    (!episodeIsMembersOnly(episode, show) && show.requiredEntitlement == null)
  )
    return null
  // Fail closed on malformed explicit policy rather than defaulting to another grant.
  if (show.requiredEntitlement != null && !readRequiredEntitlement(show.requiredEntitlement))
    return null
  const policy = podcastEntitlementForShow(show)
  if (
    !(await hasEntitlement(payload, {
      subjectId: actor.actorId,
      siteId: spec.siteId,
      ...policy,
      unmetered: true,
    }))
  )
    return null
  const audioId = idOf(episode.audio)
  if (!uuid.test(audioId)) return null
  const asset = await payload
    .findByID({ collection: 'media-assets', id: audioId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (
    !asset ||
    idOf(asset.site) !== spec.siteId ||
    asset.kind !== 'audio' ||
    asset.retentionMode === 'tombstone' ||
    asset.removeFromDiscovery ||
    ['quarantined', 'failed'].includes(asset.processingState ?? '') ||
    mediaRightsIssue(asset as DamMetadata) ||
    !audioTypes.includes(asset.mimeType ?? '')
  )
    return null
  const blob = await resolveMediaBlob(payload, asset as never)
  if (
    !blob ||
    typeof blob.storageKey !== 'string' ||
    blob.mimeType !== asset.mimeType ||
    blob.sizeBytes !== asset.sizeBytes ||
    blob.checksum !== asset.checksum ||
    typeof asset.sizeBytes !== 'number' ||
    !Number.isSafeInteger(asset.sizeBytes) ||
    asset.sizeBytes <= 0
  )
    return null
  return {
    episodeId,
    title: String(episode.title ?? '').slice(0, 200),
    showTitle: String(show.title ?? '').slice(0, 200),
    showId,
    audioId,
    blobId: idOf(blob.id),
    key: blob.storageKey,
    mime: asset.mimeType!,
    size: asset.sizeBytes,
    checksum: asset.checksum,
    episodeUpdated: episode.updatedAt,
    showUpdated: show.updatedAt,
    assetUpdated: asset.updatedAt,
    policy,
  }
}
const revision = (item: NonNullable<Awaited<ReturnType<typeof resolveProtectedEpisode>>>) =>
  createHash('sha256').update(JSON.stringify(item)).digest('hex')

/** Bounded native-only discovery, with the same canonical gate as audio.
 * Pages describe scanned candidates, never hidden counts or storage paths. */
export async function nativeProtectedPodcasts(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  page: number,
) {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 500 ||
    !(await podcastAuthority(payload, spec, actor))
  )
    return null
  // First resolve show entitlements, so even pagination is restricted to
  // shows the actor may access. The scan is bounded and explicitly incomplete.
  const shows = await payload.find({
    collection: 'podcast-shows',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { status: { in: ['published', 'updated'] } },
        { feedVisibility: { in: ['public', 'members'] } },
      ],
    },
    sort: 'id',
    limit: 100,
    depth: 1,
    overrideAccess: true,
  })
  const eligible: string[] = []
  const protectedShows: string[] = []
  for (const show of shows.docs) {
    if (
      !canRenderPodcast(show as never) ||
      (show.requiredEntitlement != null && !readRequiredEntitlement(show.requiredEntitlement))
    )
      continue
    if (
      await hasEntitlement(payload, {
        subjectId: actor.actorId,
        siteId: spec.siteId,
        ...podcastEntitlementForShow(show),
        unmetered: true,
      })
    ) {
      eligible.push(String(show.id))
      if (show.feedVisibility === 'members' || show.requiredEntitlement != null)
        protectedShows.push(String(show.id))
    }
  }
  if (!(await podcastAuthority(payload, spec, actor))) return null
  if (!eligible.length)
    return {
      siteId: spec.siteId,
      appId: spec.appId,
      specRevision: spec.revision,
      origin: spec.origin,
      offlineAllowed: false,
      episodes: [],
      nextPage: null,
      incomplete: shows.hasNextPage,
    }
  const found = await payload.find({
    collection: 'podcast-episodes',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { status: { in: ['published', 'updated'] } },
        { show: { in: eligible } },
        {
          or: [
            { membersOnly: { equals: true } },
            ...(protectedShows.length ? [{ show: { in: protectedShows } }] : []),
          ],
        },
      ],
    },
    sort: '-updatedAt',
    page,
    limit: 20,
    depth: 0,
    overrideAccess: true,
  })
  const episodes = []
  for (const candidate of found.docs) {
    const item = await resolveProtectedEpisode(payload, spec, actor, String(candidate.id))
    if (item)
      episodes.push({
        id: item.episodeId,
        title: item.title,
        showTitle: item.showTitle,
        size: item.size,
        mime: item.mime,
        revision: revision(item),
      })
  }
  if (!(await podcastAuthority(payload, spec, actor))) return null
  // Revalidate each returned record after all asynchronous reads.
  const verified = []
  for (const item of episodes) {
    const current = await resolveProtectedEpisode(payload, spec, actor, item.id)
    if (current && revision(current) === item.revision) verified.push(item)
  }
  if (!(await podcastAuthority(payload, spec, actor))) return null
  return {
    siteId: spec.siteId,
    appId: spec.appId,
    specRevision: spec.revision,
    origin: spec.origin,
    offlineAllowed: false,
    episodes: verified,
    nextPage: found.hasNextPage && page < 500 ? page + 1 : null,
    incomplete: shows.hasNextPage || (found.hasNextPage && page === 500),
  }
}

/** Canonical protected episode delivery. Native bearer is never embedded in a
 * URL, the private blob key never leaves the server, and every range rechecks
 * actor, episode, entitlement and rights. No public cache/ETag or offline grant.
 * Only unmetered grants are allowed until the shared usage ledger is wired. */
export async function nativeProtectedPodcastAudio(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  episodeId: string,
  rangeHeader: string | null,
  expectedRevision?: string | null,
): Promise<Response> {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('podcasts') ||
    !spec.features.includes('membership') ||
    !uuid.test(episodeId)
  )
    return denied()
  const read = () => resolveProtectedEpisode(payload, spec, actor, episodeId)
  const first = await read()
  if (!first || (expectedRevision != null && expectedRevision !== revision(first))) return denied()
  const parsed = parseByteRange(rangeHeader, first.size)
  if (
    parsed === null ||
    (rangeHeader !== null && !parsed) ||
    (expectedRevision != null && (!parsed || parsed.to - parsed.from + 1 > 256 * 1024))
  )
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${first.size}` },
    })
  const range = parsed ?? { from: 0, to: first.size - 1 }
  const stream = await mediaStorage(loadConfig())
    .open(first.key, range.from, range.to)
    .catch(() => null)
  if (!stream) return denied()
  try {
    const second = await read()
    if (!second || JSON.stringify(first) !== JSON.stringify(second)) {
      await stream.cancel().catch(() => undefined)
      return denied()
    }
    return new Response(stream, {
      status: parsed ? 206 : 200,
      headers: {
        ...headers,
        'Content-Type': first.mime,
        'Content-Length': String(range.to - range.from + 1),
        'Accept-Ranges': 'bytes',
        'X-Renegade-Audio-Revision': revision(first),
        ...(parsed ? { 'Content-Range': `bytes ${range.from}-${range.to}/${first.size}` } : {}),
      },
    })
  } catch {
    await stream.cancel().catch(() => undefined)
    return denied()
  }
}
