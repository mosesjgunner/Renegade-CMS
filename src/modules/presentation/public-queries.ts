import type { Album, MediaAsset } from '@/payload-types'
import { publishedPortfolio, resolvePortfolioAsset } from '../creator-studio/portfolio-public'
import { portfolioMediaKind } from '../creator-studio/portfolio-service'
import type { Payload } from 'payload'
import type { Pool } from 'pg'
import { resolveSiteSettings } from '../core/site-settings'
import { extensionCredentialBoundary } from '../extensions/provider-connection-admin'
import { readVerifiedPublicMap } from '../location/map-connection-store'
import type { HydratedGalleryItem, PresentationDocument } from './contracts'
import { slotFieldNames, type LayoutBlock } from '../public/page-builder'
import {
  createQueryAdapterCache,
  resolvePublicReference,
  runPortfolioQuery,
  runProductQuery,
  runPublicQuery,
  type QueryAdapterCache,
} from './query-adapters'
import { resolveTheme } from './registry'
import { isHiddenEverywhere } from './responsive'
import { readPublishedPresentation } from './snapshots'
import { loadPublicForm } from '../audience/form-runtime'
import { canRenderPodcast, publicVideo } from '../media/publishing'
import { publicMedia, resolveMediaReplacement } from '../media/workflow'
import { importedImageCredit } from './image-credit'
import type { HydratedAudio, HydratedPlaylist, HydratedVideo } from './contracts'

/**
 * EXTENSION-PRO A07: resolve `extension.contribution` blocks in a
 * published snapshot into sanitized view trees. Runs on the cloned
 * snapshot only (the stored presentation is never mutated, so drafts
 * stay drafts and public caches hold no private data). A contribution
 * the host cannot currently render — plugin absent, disabled, or its
 * stored props unmigratable — resolves to a non-rendered state and is
 * omitted from the page; the frozen code is logged, per the A01
 * public-missing rule. Resolution failure of the surface service
 * itself (stores unavailable) omits every contribution rather than
 * leaking a fallback into public output.
 */
async function hydrateExtensionContributions(
  payload: Payload,
  document: PresentationDocument,
): Promise<PresentationDocument> {
  const blocks: LayoutBlock[] = []
  const registry = resolveTheme(document.theme.id).componentRegistry
  const collect = (list: readonly LayoutBlock[]) => {
    for (const block of list) {
      blocks.push(block)
      const definition = registry[block.component]
      if (!definition) continue
      for (const field of slotFieldNames(definition)) {
        const children = block.props[field]
        if (Array.isArray(children)) collect(children as LayoutBlock[])
      }
    }
  }
  for (const list of Object.values(document.slots)) if (Array.isArray(list)) collect(list)
  const targets = blocks.filter((block) => block.component === 'extension.contribution')
  if (targets.length === 0) return document

  let service: Awaited<
    ReturnType<typeof import('../extensions/surface-service').createPayloadSurfaceService>
  > | null = null
  try {
    const { createPayloadSurfaceService } = await import('../extensions/surface-service')
    service = await createPayloadSurfaceService(payload)
  } catch (error) {
    console.warn(
      `[extensions] contribution resolution unavailable: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  for (const block of targets) {
    const contributionId =
      typeof block.props.contributionId === 'string' ? block.props.contributionId : ''
    let values: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(
        typeof block.props.valuesJson === 'string' ? block.props.valuesJson : '{}',
      )
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        values = parsed as Record<string, unknown>
    } catch {
      block.props.resolution = 'invalid'
      continue
    }
    const propsVersion = typeof block.props.propsVersion === 'number' ? block.props.propsVersion : 1
    if (!service) {
      block.props.resolution = 'missing'
      console.warn(
        `[extensions] public contribution omitted: ${contributionId || '(unnamed)'} (surface.store_unavailable)`,
      )
      continue
    }
    const resolution = service.resolveContributionView(contributionId, values, propsVersion)
    if (resolution.state === 'rendered') {
      block.props.resolvedView = resolution.view
      block.props.resolution = 'rendered'
    } else {
      block.props.resolution = resolution.state
      console.warn(
        `[extensions] public contribution omitted: ${contributionId || '(unnamed)'} (${resolution.code})`,
      )
    }
  }
  return document
}

export async function hydratePublicLayoutRecord(payload: Payload, record: Record<string, unknown>) {
  const snapshot = readPublishedPresentation(record.publishedPresentation)
  if (!snapshot) return record
  const site = typeof record.site === 'string' ? record.site : (record.site as { id?: string })?.id
  if (snapshot.document.siteId !== site) throw new Error('Published presentation scope mismatch.')
  return {
    ...record,
    publishedPresentation: {
      ...snapshot,
      document: await hydrateExtensionContributions(
        payload,
        await hydratePublicComposition(
          payload,
          await hydratePublicQueries(payload, snapshot.document),
        ),
      ),
    },
  }
}

/** Resolve public query blocks on a copy, never in the stored presentation. */
export async function hydratePublicQueries(payload: Payload, document: PresentationDocument) {
  const next = structuredClone(document)
  // SITE-02 PX-08: query execution lives in the adapter layer now —
  // one find per distinct query per document (this cache), the frozen
  // vocabulary's tag filter applied, and the richer HydratedQueryItem
  // projection. The component set and the article content-type rule
  // are unchanged from the inline implementation this replaces.
  const cache = createQueryAdapterCache()
  const theme = resolveTheme(document.theme.id)
  // SITE-04 CE-04 fix (CE04-03): the walk descends into container slot
  // children with the same recursion the composition hydrator's
  // visitBlock uses — a query block nested inside a section/columns
  // block executes its query exactly like a top-level one. The shared
  // adapter cache spans the whole walk, so identical queries across
  // nesting levels still execute once (no N+1), and PX-08's
  // permission/cap discipline is unchanged (it lives in the adapter).
  const visit = async (block: LayoutBlock): Promise<void> => {
    if (isHiddenEverywhere(block)) return
    if (
      [
        'publisher.article-list',
        'publisher.feature-grid',
        'publisher.article-grid',
        'publisher.event-list',
        'publisher.content-carousel',
        'publisher.query-list',
      ].includes(block.component)
    ) {
      const query =
        block.props.query && typeof block.props.query === 'object'
          ? (block.props.query as Record<string, unknown>)
          : {}
      const collection = String(
        query.collection ?? (block.component === 'publisher.event-list' ? 'events' : 'content'),
      )
      block.props.queryResults = []
      const outcome = await runPublicQuery(
        payload,
        document.siteId,
        { ...query, collection },
        {
          cache,
          ...(collection === 'content' &&
          ['publisher.article-list', 'publisher.article-grid'].includes(block.component)
            ? { contentType: 'article' }
            : {}),
        },
      )
      if (outcome.state === 'ok') block.props.queryResults = outcome.items
      else if (outcome.state === 'unavailable') block.props.queryUnavailable = outcome.reason
    }
    const definition = theme.componentRegistry[block.component]
    if (!definition) return
    for (const field of slotFieldNames(definition)) {
      const children = block.props[field]
      if (!Array.isArray(children)) continue
      for (const child of children as LayoutBlock[]) await visit(child)
    }
  }
  for (const blocks of Object.values(next.slots))
    for (const block of blocks ?? []) await visit(block as LayoutBlock)
  return next
}

type StoreDoc = Record<string, unknown>

const referenceOf = (value: unknown): { id: string; siteId: string } | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as StoreDoc
  return {
    id: typeof record.id === 'string' ? record.id : '',
    siteId: typeof record.siteId === 'string' ? record.siteId : '',
  }
}

const docSite = (doc: StoreDoc): string =>
  typeof doc.site === 'string' ? doc.site : String((doc.site as { id?: unknown })?.id ?? '')

const MAX_GALLERY_ITEMS = 60

/**
 * Resolve a gallery block's album into bounded media projections (S2-06).
 * The album and every asset must belong to the document's site; foreign
 * items are dropped, and a missing/foreign/non-public album resolves to
 * an explicit unavailable reason instead of invented content.
 */
async function resolveGalleryBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const reference = referenceOf(block.props.album)
  if (!reference?.id) return
  if (reference.siteId && reference.siteId !== siteId) {
    block.props.galleryUnavailable = 'The selected album belongs to another site.'
    return
  }
  const found = await payload.find({
    collection: 'albums',
    where: { and: [{ id: { equals: reference.id } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const album = (found.docs as unknown as StoreDoc[])[0]
  const page =
    album && (await publishedPortfolio(payload, 'albums', album as unknown as Album, siteId))
  if (!page || page.draft.visibility !== 'public') {
    block.props.galleryUnavailable = 'The selected album is not available on this site.'
    return
  }
  const items = page.draft.sections
    .flatMap((section) => section.blocks)
    .filter((block) => block.kind === 'image')
  const galleryItems: HydratedGalleryItem[] = []
  for (const item of items.slice(0, MAX_GALLERY_ITEMS)) {
    const mediaId = item.media
    if (!mediaId) continue
    const rawAsset = (await payload
      .findByID({
        collection: 'media-assets',
        id: mediaId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)) as StoreDoc | null
    const asset =
      rawAsset && (await resolvePortfolioAsset(payload, page, rawAsset as unknown as MediaAsset))
    if (!asset || portfolioMediaKind(asset) !== 'image') continue
    const variantResult = await payload.find({
      collection: 'media-variants',
      where: { asset: { equals: asset.id } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    galleryItems.push({
      accessQuery: new URLSearchParams({ portfolio: `albums:${page.doc.id}` }).toString(),
      media: {
        id: mediaId,
        title: typeof asset.title === 'string' ? asset.title : null,
        altText:
          (typeof item.alt === 'string' && item.alt) ||
          (typeof asset.altText === 'string' ? asset.altText : null),
        width: typeof asset.width === 'number' ? asset.width : null,
        height: typeof asset.height === 'number' ? asset.height : null,
        mimeType: typeof asset.mimeType === 'string' ? asset.mimeType : null,
        variants: (variantResult.docs as unknown as StoreDoc[]).map((variant) => ({
          recipeKey: typeof variant.recipeKey === 'string' ? variant.recipeKey : null,
          format: typeof variant.format === 'string' ? variant.format : null,
          width: typeof variant.width === 'number' ? variant.width : null,
          height: typeof variant.height === 'number' ? variant.height : null,
          processingState:
            typeof variant.processingState === 'string' ? variant.processingState : null,
        })),
      },
      caption:
        (typeof item.caption === 'string' && item.caption) ||
        (typeof asset.caption === 'string' ? asset.caption : undefined),
      credits: typeof item.credit === 'string' && item.credit ? item.credit : undefined,
    })
  }
  if (!galleryItems.length) {
    block.props.galleryUnavailable = 'The selected album has no public media yet.'
    return
  }
  block.props.galleryItems = galleryItems
}

/**
 * Resolve an image block's media reference (SITE-04 CE-04 fix,
 * CE04-01). Until this fix `publisher.image` had no composition
 * resolver at all: the block rendered its stored `/media/<id>` href
 * blind, so deleting the referenced asset left a dead image on the
 * published page forever. The resolver follows the sibling pattern —
 * the asset must exist on the document's own site; a missing or
 * foreign asset resolves to an explicit unavailable reason the
 * renderer shows instead of the dead URL. A block whose media prop
 * carries no canonical reference is left untouched (the renderer's
 * own configuration state).
 */
async function resolveImageBlock(
  payload: Payload,
  siteId: string,
  block: LayoutBlock,
  cache: Map<string, Promise<StoreDoc | undefined>>,
) {
  delete block.props.importedImageCredit
  delete block.props.hydratedImageDimensions
  delete block.props.imageUnavailable
  const media =
    block.props.media && typeof block.props.media === 'object'
      ? (block.props.media as StoreDoc)
      : null
  if (!media) return
  const reference = referenceOf(media)
  const hrefId =
    typeof media.href === 'string' ? media.href.match(/\/media\/([a-f0-9-]+)/i)?.[1] : undefined
  const mediaId = reference?.id || hrefId
  if (!mediaId) return
  if (reference?.siteId && reference.siteId !== siteId) {
    block.props.imageUnavailable = 'The selected image belongs to another site.'
    return
  }
  // The document is already site-scoped. Reuse one canonical lookup per
  // distinct image across hero/image blocks, including linked pattern instances.
  let lookup = cache.get(mediaId)
  if (!lookup) {
    lookup = (async () => {
      const found = await payload.find({
        collection: 'media-assets',
        where: { and: [{ id: { equals: mediaId } }, { site: { equals: siteId } }] },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      const asset = (found.docs as unknown as StoreDoc[])[0]
      if (!asset || docSite(asset) !== siteId) return undefined
      // Resolve the same bounded replacement chain as the delivery route,
      // including rights, quarantine, private and retirement checks. It does
      // not grant delivery: /media still independently verifies public use.
      if (['Openverse', 'Wikimedia Commons'].includes(String(asset.source))) {
        return publicMedia(payload, mediaId)
      }
      return resolveMediaReplacement(payload, asset, true)
    })()
    cache.set(mediaId, lookup)
  }
  const deliverable = await lookup
  if (!deliverable || docSite(deliverable) !== siteId) {
    block.props.imageUnavailable = 'The selected image is not available on this site.'
    return
  }
  if (hrefId !== mediaId) return
  const width = deliverable.width
  const height = deliverable.height
  // Only dimensions of the resolved image, never its private metadata or
  // arbitrary author-provided dimensions, are projected into public output.
  if (
    reference?.id === mediaId &&
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    Number(width) > 0 &&
    Number(height) > 0
  ) {
    block.props.hydratedImageDimensions = { id: mediaId, width, height }
  }
  const credit = importedImageCredit(deliverable, siteId)
  if (credit) block.props.importedImageCredit = credit
}

/** Resolve a form block through the audience runtime: published, site-scoped, consent intact. */
async function resolveFormBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const reference = referenceOf(block.props.form)
  if (!reference?.id) return
  const loaded = await loadPublicForm(payload, reference.id, siteId).catch(() => null)
  if (!loaded) {
    block.props.formUnavailable = 'The selected form is not published on this site.'
    return
  }
  block.props.formDefinition = {
    id: String(loaded.form.id),
    title: String(loaded.form.title ?? loaded.form.name ?? 'Form'),
    fields: loaded.snapshot.fields,
    consentText: loaded.snapshot.consentText,
    endpoint: `/api/forms/${String(loaded.form.id)}`,
  }
}

/** Resolve an embed block through the media publishing policy: approved providers only. */
async function resolveEmbedBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const reference = referenceOf(block.props.link)
  if (!reference?.id) return
  const found = await payload.find({
    collection: 'videos',
    where: { and: [{ id: { equals: reference.id } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const record = (found.docs as unknown as StoreDoc[])[0]
  if (!record) {
    block.props.embedUnavailable = 'The selected video is not available on this site.'
    return
  }
  try {
    const video = publicVideo(record)
    if (!video.available) block.props.embedUnavailable = video.message
    else if (video.kind !== 'embed')
      block.props.embedUnavailable = 'This video is hosted natively and cannot be embedded here.'
    else
      block.props.embed = {
        url: video.embedUrl,
        title: typeof record.title === 'string' ? record.title : 'Video',
        provider: typeof record.provider === 'string' ? record.provider : undefined,
      }
  } catch {
    block.props.embedUnavailable = 'This video is not an approved embed.'
  }
}

const captionIdentifier = (value: unknown): string =>
  String((value as { id?: string } | null)?.id ?? value ?? '')

/**
 * Resolve a video block (SITE-02 PX-04) through the same media
 * publishing policy the video page uses: availability is gated by
 * `publicVideo`, embed URLs pass the approved-provider check, and a
 * native video projects only the playback URLs its asset's outputs
 * honestly support (baseline MP4 required; HLS/poster/captions when
 * the pipeline produced them).
 */
async function resolveVideoBlock(
  payload: Payload,
  siteId: string,
  block: LayoutBlock,
  referenceKey = 'link',
) {
  const reference = referenceOf(block.props[referenceKey])
  if (!reference?.id) return
  const found = await payload.find({
    collection: 'videos',
    where: { and: [{ id: { equals: reference.id } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 1,
    overrideAccess: true,
  } as never)
  const record = (found.docs as unknown as StoreDoc[])[0]
  if (!record) {
    block.props.videoUnavailable = 'The selected video is not available on this site.'
    return
  }
  let video: ReturnType<typeof publicVideo>
  try {
    video = publicVideo(record)
  } catch {
    block.props.videoUnavailable = 'This video is not an approved embed.'
    return
  }
  if (!video.available) {
    block.props.videoUnavailable = video.message
    return
  }
  const title = typeof record.title === 'string' ? record.title : 'Video'
  if (video.kind === 'embed') {
    const projection: HydratedVideo = {
      kind: 'embed',
      title,
      embedUrl: video.embedUrl,
      provider: typeof record.provider === 'string' ? record.provider : undefined,
    }
    block.props.videoProjection = projection
    return
  }
  const asset =
    record.videoAsset && typeof record.videoAsset === 'object'
      ? (record.videoAsset as StoreDoc)
      : null
  const outputs = (
    asset?.processingState === 'ready' && Array.isArray(asset?.outputs)
      ? asset.outputs
      : Array.isArray(asset?.lastGoodOutputs)
        ? asset.lastGoodOutputs
        : []
  ) as StoreDoc[]
  const filenames = new Set(outputs.map((item) => item.filename))
  if (!asset || !filenames.has('baseline.mp4')) {
    block.props.videoUnavailable = 'This video is still being prepared for playback.'
    return
  }
  const captions = (Array.isArray(record.captions) ? record.captions : []).map((caption) => {
    const item = caption as StoreDoc
    return {
      src: `/video-captions/${captionIdentifier(item.id)}`,
      language: String(item.language ?? ''),
      label: String(item.label ?? ''),
      default: Boolean(item.default),
      kind: (String(item.kind ?? 'subtitles') === 'captions' ? 'captions' : 'subtitles') as
        | 'captions'
        | 'subtitles',
    }
  })
  const projection: HydratedVideo = {
    kind: 'native',
    title,
    src: `/video-media/${String(asset.id)}/baseline.mp4`,
    hlsSrc: filenames.has('stream.m3u8')
      ? `/video-media/${String(asset.id)}/stream.m3u8`
      : undefined,
    poster: filenames.has('poster.jpg') ? `/video-media/${String(asset.id)}/poster.jpg` : undefined,
    captions,
  }
  block.props.videoProjection = projection
}

const MAX_AUDIO_CHAPTERS = 100

/**
 * Project one episode to its public audio shape (shared by the
 * single-episode resolver and the PX-05 playlist resolver, so the
 * lock rule lives in exactly one place): a members-gated episode —
 * episode flag, members-only feed, or a required entitlement on the
 * show — projects as `locked: true` with NO audio URL. An unlocked
 * episode with no playable audio projects as null (nothing honest to
 * offer). Chapters are bounded; the transcript is never projected.
 */
function projectEpisodeAudio(episode: StoreDoc, show: StoreDoc | null): HydratedAudio | null {
  const title = typeof episode.title === 'string' ? episode.title : 'Podcast episode'
  const locked = Boolean(
    episode.membersOnly || show?.feedVisibility === 'members' || show?.requiredEntitlement,
  )
  if (locked) return { title, locked: true }
  const audio =
    episode.audio && typeof episode.audio === 'object' ? (episode.audio as StoreDoc) : null
  const src = audio
    ? `/media/${String(audio.id)}`
    : typeof episode.externalUrl === 'string'
      ? episode.externalUrl
      : undefined
  if (!src) return null
  const chapters = (Array.isArray(episode.chapters) ? episode.chapters : [])
    .slice(0, MAX_AUDIO_CHAPTERS)
    .map((chapter) => {
      const item = chapter as StoreDoc
      return {
        title: String(item.title ?? ''),
        startTime: Number(item.startTime ?? item.startSeconds ?? 0),
      }
    })
  return {
    title,
    locked: false,
    src,
    mimeType: String(audio?.mimeType ?? episode.enclosureMimeType ?? 'audio/mpeg'),
    chapters,
  }
}

/**
 * Resolve an audio block (SITE-02 PX-04) to a podcast episode under the
 * episode page's own rules: `canRenderPodcast` gates publication, and a
 * members-gated episode (episode flag, members-only feed, or a required
 * entitlement on the show) projects as locked with NO enclosure URL.
 * Chapters are bounded; the transcript is not projected (the episode
 * page is the transcript surface).
 */
async function resolveAudioBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const reference = referenceOf(block.props.link)
  if (!reference?.id) return
  const found = await payload.find({
    collection: 'podcast-episodes',
    where: { and: [{ id: { equals: reference.id } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 1,
    overrideAccess: true,
  } as never)
  const episode = (found.docs as unknown as StoreDoc[])[0]
  if (!episode || !canRenderPodcast(episode)) {
    block.props.audioUnavailable = 'The selected episode is not available on this site.'
    return
  }
  const show = episode.show && typeof episode.show === 'object' ? (episode.show as StoreDoc) : null
  const projection = projectEpisodeAudio(episode, show)
  if (!projection) {
    block.props.audioUnavailable = 'This episode has no playable audio yet.'
    return
  }
  block.props.audioProjection = projection
}

const MAX_PLAYLIST_EPISODES = 12

/**
 * Resolve a playlist block (SITE-02 PX-05) to a show's recent
 * episodes. The show and every episode must belong to the document's
 * site; episodes pass the same `canRenderPodcast` gate and the same
 * projection as the single-episode resolver, so a members-gated
 * episode is listed by title with NO enclosure URL. The count is
 * bounded (the block's `limit` prop, clamped to 1–12). Unlocked
 * episodes with no playable audio are skipped — a playlist entry
 * that cannot play would be a painted door.
 */
async function resolvePlaylistBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const reference = referenceOf(block.props.show)
  if (!reference?.id) return
  const foundShow = await payload.find({
    collection: 'podcast-shows',
    where: { and: [{ id: { equals: reference.id } }, { site: { equals: siteId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const show = (foundShow.docs as unknown as StoreDoc[])[0]
  if (!show) {
    block.props.playlistUnavailable = 'The selected show is not available on this site.'
    return
  }
  const limit = Math.min(
    MAX_PLAYLIST_EPISODES,
    Math.max(1, Math.trunc(Number(block.props.limit)) || 8),
  )
  const foundEpisodes = await payload.find({
    collection: 'podcast-episodes',
    where: { and: [{ show: { equals: reference.id } }, { site: { equals: siteId } }] },
    limit: MAX_PLAYLIST_EPISODES * 2,
    sort: '-createdAt',
    depth: 1,
    overrideAccess: true,
  } as never)
  const episodes: HydratedAudio[] = []
  for (const episode of foundEpisodes.docs as unknown as StoreDoc[]) {
    if (episodes.length >= limit) break
    if (!canRenderPodcast(episode)) continue
    const episodeShow =
      episode.show && typeof episode.show === 'object' ? (episode.show as StoreDoc) : show
    const projection = projectEpisodeAudio(episode, episodeShow)
    if (projection) episodes.push(projection)
  }
  if (!episodes.length) {
    block.props.playlistUnavailable = 'This show has no playable episodes yet.'
    return
  }
  const projection: HydratedPlaylist = {
    title: typeof show.title === 'string' ? show.title : 'Podcast playlist',
    episodes,
  }
  block.props.playlistProjection = projection
}

/**
 * Resolve a query-item block (SITE-02 PX-08) to ONE public item. The
 * block's reference binding, when present, is executed by the binding
 * pass below and wins; otherwise the block's own reference + collection
 * props go through the item adapter. A members-gated item projects
 * locked (title only) — the renderer shows the lock, never a link.
 */
async function resolveQueryItemBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  if (block.props.bindingItem || typeof block.props.bindingUnavailable === 'string') return
  const reference = referenceOf(block.props.reference)
  if (!reference?.id) return
  const collection = typeof block.props.collection === 'string' ? block.props.collection : 'content'
  const outcome = await resolvePublicReference(payload, siteId, collection, reference.id)
  if (outcome.state === 'unavailable') block.props.queryItemUnavailable = outcome.reason
  else block.props.queryItem = outcome.item
}

/**
 * Resolve a product carousel (SITE-02 PX-08) through the commerce
 * adapter: published, same-site products with the catalog route's own
 * price/availability presentation. An empty catalog is a state, not
 * an error — the renderer shows its empty message; only a missing or
 * unreadable catalog is unavailable.
 */
async function resolveProductCarouselBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const outcome = await runProductQuery(payload, siteId, {
    limit: block.props.limit,
    featuredOnly: block.props.featuredOnly === 'yes',
  })
  if (outcome.state === 'ok') block.props.productSlides = outcome.items
  else if (outcome.state === 'empty') block.props.productSlides = []
  else block.props.productsUnavailable = outcome.reason
}

/**
 * Resolve a portfolio grid (SITE-02 PX-08) through the portfolio
 * adapter: the site's publicly visible albums and creator projects,
 * gated by the portfolio module itself. Members-visibility pages
 * never reach the projection.
 */
async function resolvePortfolioGridBlock(payload: Payload, siteId: string, block: LayoutBlock) {
  const outcome = await runPortfolioQuery(payload, siteId, { limit: block.props.limit })
  if (outcome.state === 'ok') block.props.portfolioItems = outcome.items
  else if (outcome.state === 'empty') block.props.portfolioItems = []
  else block.props.portfolioUnavailable = outcome.reason
}

/**
 * Execute a block's revision-R1 binding (SITE-02 PX-08). Until this
 * packet the vocabulary was validated and preserved but executed
 * nowhere — a bound block rendered sample content forever. Query
 * bindings run through the adapter layer on the document's shared
 * cache; reference bindings project the reference's own public face
 * (the canonical pointer selected from this site at authoring time,
 * re-checked here) — a reference carries no collection, so no record
 * payload is ever fetched for it, and a foreign-site reference
 * resolves to an explicit unavailable reason.
 */
async function resolveBindingBlock(context: VisitContext, block: LayoutBlock) {
  const binding = block.binding
  if (!binding) return
  if (binding.kind === 'query') {
    const outcome = await runPublicQuery(context.payload, context.siteId, binding.query, {
      cache: context.cache,
    })
    if (outcome.state === 'ok') block.props.bindingResults = outcome.items
    else if (outcome.state === 'empty') block.props.bindingResults = []
    else block.props.bindingUnavailable = outcome.reason
    return
  }
  const reference = binding.reference
  if (!reference?.id || reference.siteId !== context.siteId) {
    block.props.bindingUnavailable = 'The bound item belongs to another site.'
    return
  }
  const href =
    typeof reference.href === 'string' &&
    reference.href.startsWith('/') &&
    !reference.href.startsWith('//')
      ? reference.href
      : undefined
  block.props.bindingItem = {
    id: reference.id,
    title: reference.label,
    ...(href ? { href } : {}),
  }
}

async function resolveContactMap(payload: Payload, siteId: string, block: LayoutBlock) {
  delete block.props.hydratedMap
  if (block.props.showMap !== true || typeof block.props.address !== 'string') return
  try {
    const { configured, cipher } = extensionCredentialBoundary()
    if (!configured) return
    const origin = (await resolveSiteSettings(payload, { includeTheme: false }))
      .canonicalOriginsBySite[siteId]
    if (!origin) return
    const map = await readVerifiedPublicMap(
      (payload.db as typeof payload.db & { pool: Pool }).pool,
      cipher,
      {
        siteId,
        origin,
        address: block.props.address,
        now: new Date().toISOString(),
      },
    )
    if (map?.verification === 'real-provider')
      block.props.hydratedMap = { src: map.src, address: map.address }
  } catch {
    // Missing table/configuration or a revoked provider never breaks contact information.
  }
}

const compositionResolvers: Record<
  string,
  (payload: Payload, siteId: string, block: LayoutBlock) => Promise<void>
> = {
  'publisher.contact-info': resolveContactMap,
  'publisher.album-and-gallery': resolveGalleryBlock,
  'publisher.form': resolveFormBlock,
  'publisher.custom-embed': resolveEmbedBlock,
  'publisher.video': resolveVideoBlock,
  'publisher.audio': resolveAudioBlock,
  // PX-05: the carousel hydrates its album exactly like the gallery.
  'publisher.carousel': resolveGalleryBlock,
  // PX-05: the background-media hero resolves its optional background
  // video from its `video` reference through the same policy.
  'publisher.hero-media': (payload, siteId, block) =>
    resolveVideoBlock(payload, siteId, block, 'video'),
  // PX-05: the playlist resolves its show's episodes.
  'publisher.playlist': resolvePlaylistBlock,
  // The retired contact-form placeholder resolves its selected form
  // exactly like the real form block (SITE-02 PX-04).
  'publisher.contact-form-placeholder': resolveFormBlock,
  // SITE-02 PX-08: dynamic bindings and queries.
  'publisher.query-item': resolveQueryItemBlock,
  'commerce.product-carousel': resolveProductCarouselBlock,
  'publisher.portfolio-grid': resolvePortfolioGridBlock,
  // SITE-04 CE-04 (CE04-01): the image block resolves its media
  // reference so a deleted asset degrades to an explicit reason.
}

const MAX_PATTERN_DEPTH = 5

/** The blocks a pattern published: its frozen snapshot first, then the
 * revision-history entry at the published revision, then the record's own
 * blocks when the record itself is the published revision. Draft state
 * (any newer revision) is never read. */
function publishedPatternBlocks(record: StoreDoc): LayoutBlock[] | null {
  const publishedRevision =
    typeof record.publishedRevision === 'number' ? record.publishedRevision : null
  if (!publishedRevision || publishedRevision < 1) return null
  const snapshot = readPublishedPresentation(record.publishedPresentation)
  if (snapshot) {
    const blocks = snapshot.document.slots.main ?? Object.values(snapshot.document.slots)[0]
    if (Array.isArray(blocks)) return structuredClone(blocks) as LayoutBlock[]
  }
  const history = Array.isArray(record.revisionHistory)
    ? (record.revisionHistory as StoreDoc[])
    : []
  const entry = history.find((item) => item.revision === publishedRevision)
  if (entry && Array.isArray(entry.blocks)) return structuredClone(entry.blocks) as LayoutBlock[]
  if (record.revision === publishedRevision && Array.isArray(record.blocks))
    return structuredClone(record.blocks) as LayoutBlock[]
  return null
}

type VisitContext = {
  payload: Payload
  siteId: string
  theme: ReturnType<typeof resolveTheme>
  /** SITE-02 PX-08: the document's shared query-adapter cache, so
   * identical bound queries across blocks execute exactly once. */
  cache: QueryAdapterCache
  imageCache: Map<string, Promise<StoreDoc | undefined>>
}

/**
 * Resolve one linked pattern block (S2-07). Policy: linked instances
 * follow the pattern's latest published revision. The chain carries the
 * pattern ids already open on this branch, so cycles terminate with an
 * explicit reason on the innermost instance instead of recursing.
 * Broken-link metadata (patternId/patternName/patternVersion) is never
 * rewritten — only `patternResolution` or `patternUnavailable` is added.
 */
async function resolvePatternBlock(
  context: VisitContext,
  block: LayoutBlock,
  chain: string[],
): Promise<void> {
  if (block.props.mode === 'snapshot') return
  const patternId = typeof block.props.patternId === 'string' ? block.props.patternId : ''
  if (!patternId) {
    block.props.patternUnavailable = 'Pattern reference is missing.'
    return
  }
  if (chain.includes(patternId)) {
    block.props.patternUnavailable = 'Pattern cycle detected.'
    return
  }
  if (chain.length >= MAX_PATTERN_DEPTH) {
    block.props.patternUnavailable = 'Pattern nesting limit reached.'
    return
  }
  const found = await context.payload.find({
    collection: 'page-layouts',
    where: {
      and: [
        { id: { equals: patternId } },
        { site: { equals: context.siteId } },
        { surface: { equals: 'pattern' } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const record = (found.docs as unknown as StoreDoc[])[0]
  if (!record || (record.visibility !== undefined && record.visibility !== 'public')) {
    block.props.patternUnavailable = 'The linked pattern is not available on this site.'
    return
  }
  const blocks = publishedPatternBlocks(record)
  if (!blocks) {
    block.props.patternUnavailable = 'The linked pattern has no published revision.'
    return
  }
  const nextChain = [...chain, patternId]
  for (const inner of blocks) await visitBlock(context, inner, nextChain)
  block.props.patternResolution = {
    name: typeof record.name === 'string' ? record.name : patternId,
    version: record.publishedRevision as number,
    blocks,
  }
}

/** Visit one block: composition resolvers, pattern resolution, then one
 * level into container slot children. Sibling branches keep separate
 * pattern chains. */
async function visitBlock(
  context: VisitContext,
  block: LayoutBlock,
  chain: string[],
): Promise<void> {
  if (isHiddenEverywhere(block)) return
  await resolveBindingBlock(context, block)
  const resolver = compositionResolvers[block.component]
  if (resolver) await resolver(context.payload, context.siteId, block)
  if (block.component === 'publisher.hero' || block.component === 'publisher.image')
    await resolveImageBlock(context.payload, context.siteId, block, context.imageCache)
  if (block.component === 'publisher.pattern') await resolvePatternBlock(context, block, chain)
  const definition = context.theme.componentRegistry[block.component]
  if (!definition) return
  for (const field of slotFieldNames(definition)) {
    const children = block.props[field]
    if (!Array.isArray(children)) continue
    for (const child of children as LayoutBlock[]) await visitBlock(context, child, chain)
  }
}

/**
 * Resolve media/form/embed composition blocks and linked patterns on a
 * copy of the document (S2-06/S2-07), descending into container slot
 * children and resolved pattern bodies. References stay in the stored
 * props; only bounded projections are added, so theme changes never
 * lose the canonical records a block points at.
 */
export async function hydratePublicComposition(
  payload: Payload,
  document: PresentationDocument,
): Promise<PresentationDocument> {
  const next = structuredClone(document)
  const context: VisitContext = {
    payload,
    siteId: document.siteId,
    theme: resolveTheme(document.theme.id),
    cache: createQueryAdapterCache(),
    imageCache: new Map(),
  }
  for (const blocks of Object.values(next.slots))
    for (const block of blocks ?? []) await visitBlock(context, block, [])
  return next
}

/**
 * The same resolution for a builder PageLayout (draft preview parity):
 * preview output follows the identical published-only pattern policy as
 * public output, so what an operator previews is what publishes.
 */
export async function hydrateLayoutPatterns(
  payload: Payload,
  layout: { siteId: string; themeId: string; blocks: LayoutBlock[] },
): Promise<LayoutBlock[]> {
  const blocks = structuredClone(layout.blocks)
  const context: VisitContext = {
    payload,
    siteId: layout.siteId,
    theme: resolveTheme(layout.themeId),
    cache: createQueryAdapterCache(),
    imageCache: new Map(),
  }
  for (const block of blocks) await visitBlock(context, block, [])
  return blocks
}
