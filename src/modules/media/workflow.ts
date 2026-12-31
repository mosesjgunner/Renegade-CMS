import type { Payload } from 'payload'
import { open } from 'node:fs/promises'

import { canRenderPublic, type PublicState } from '../public/contracts'
import { isPublicPageLayout } from '../public/layout-visibility'
import { resolveTheme } from '../presentation/registry'
import type { PublishedPresentation } from '../presentation/snapshots'
import type { AppConfig } from '../core/config'
import { assertTeamPermission, type TeamScope } from '../collaboration/service'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import { findIfRegistered } from '../public/registered-collections'
import {
  inspectAudioMetadata,
  inspectMedia,
  MediaCapacityError,
  mediaObjectKey,
  mediaStorage,
} from './storage'
import {
  contentRecipeKeysForDemand,
  intakeRecipeKeys,
  queueAssetVariantGeneration,
} from './variants'
import { recordMediaUsage } from './usage'
import { validateWebVtt } from './video'

type Doc = Record<string, unknown>
const id = (value: unknown) =>
  typeof value === 'string' ? value : String((value as { id?: string } | undefined)?.id ?? '')
const cleanText = (value: string | undefined, label: string, maxLength: number) => {
  const cleaned = (value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length > maxLength) throw new MediaWorkflowError(`${label} is too long.`)
  return cleaned
}
const replacementLimit = 8
export type MediaLifecycle = 'draft' | 'scheduled' | 'public'
export type ReplacementMode = 'new-asset' | 'selected-usages' | 'all-usages'
export type DamMetadata = {
  title?: string
  altText?: string
  caption?: string
  description?: string
  creatorCredit?: string
  source?: string
  copyrightOwner?: string
  license?: string
  licenseType?: string
  licenseUrl?: string
  usageRestrictions?: string
  consentReference?: string
  modelReleaseReference?: string
  propertyReleaseReference?: string
  embargoUntil?: string | null
  rightsExpiresAt?: string | null
  rightsStatus?: string
  governanceEnabled?: boolean
  customMetadata?: Record<string, unknown>
  retentionMode?: 'permanent' | 'scheduled-archive' | 'archive' | 'tombstone' | 'delete-candidate'
  tombstoneLabel?: string | null
  removeFromDiscovery?: boolean
}

const replacementMetadataFields = [
  'caption',
  'description',
  'creatorCredit',
  'credits',
  'source',
  'copyrightOwner',
  'license',
  'licenseType',
  'licenseUrl',
  'rightsSourceUrl',
  'rightsExpiresAt',
  'embargoUntil',
  'usageRestrictions',
  'consentReference',
  'modelReleaseReference',
  'propertyReleaseReference',
  'governanceEnabled',
  'customMetadata',
  'tags',
  'collections',
  'originalExportAllowed',
  'rightsStatus',
  'retentionMode',
  'retentionExpiresAt',
  'retentionHold',
  'removeFromDiscovery',
  'tombstoneLabel',
  'publicPolicy',
] as const

const inheritedReplacementMetadata = (original: Doc) =>
  Object.fromEntries(
    replacementMetadataFields
      .filter((field) => original[field] !== undefined)
      .map((field) => [field, original[field]]),
  )

export class MediaWorkflowError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export async function assertMediaPermission(
  payload: Payload,
  user: Doc | null | undefined,
  scope: TeamScope,
  permission: 'content.read' | 'content.edit',
) {
  if (!user || !['owner', 'staff', 'administrator'].includes(String(user.role)))
    throw new MediaWorkflowError('Staff access is required.', 403)
  if (user.role === 'owner') {
    if (scope.siteId) {
      const hasSiteAccess = await checkOperatorSiteAccess(payload, user, scope.siteId)
      if (!hasSiteAccess) {
        throw new MediaWorkflowError('Site scope access denied.', 403)
      }
    }
    return
  }
  const memberId = id(user.member)
  if (!memberId) throw new MediaWorkflowError('A staff member identity is required.', 403)
  try {
    await assertTeamPermission(payload as never, memberId, scope, permission)
  } catch {
    if (scope.siteId) {
      const hasSiteAccess = await checkOperatorSiteAccess(payload, user, scope.siteId)
      if (hasSiteAccess) return
    }
    throw new MediaWorkflowError('Site scope access denied.', 403)
  }
}

export async function uploadMedia(
  payload: Payload,
  config: AppConfig,
  input: {
    user: Doc | null | undefined
    scope: TeamScope
    title: string
    altText?: string
    caption?: string
    focalPoint?: { x: number; y: number }
    originalFilename?: string
    bytes: Uint8Array
  },
) {
  await assertMediaPermission(payload, input.user, input.scope, 'content.edit')
  return persistMediaUpload(payload, config, input, input.bytes.byteLength)
}

type OpenMediaProvenance = {
  source: 'Openverse' | 'Wikimedia Commons'
  creatorCredit?: string
  copyrightOwner?: string
  license: string
  licenseType: 'public-domain' | 'creative-commons'
  licenseUrl?: string
  rightsSourceUrl?: string
  fingerprint?: string
}

/** Add reviewed upstream rights to the canonical asset's initial write. */
export async function uploadOpenMedia(
  payload: Payload,
  config: AppConfig,
  input: Parameters<typeof uploadMedia>[2],
  provenance: OpenMediaProvenance,
) {
  await assertMediaPermission(payload, input.user, input.scope, 'content.edit')
  return persistMediaUpload(
    payload,
    config,
    input,
    input.bytes.byteLength,
    undefined,
    undefined,
    provenance,
  )
}

export async function uploadMediaFile(
  payload: Payload,
  config: AppConfig,
  input: Omit<Parameters<typeof uploadMedia>[2], 'bytes'>,
  file: { filename: string; size: number; checksum: string },
  sourceUploadSessionId?: string,
) {
  await assertMediaPermission(payload, input.user, input.scope, 'content.edit')
  const handle = await open(file.filename, 'r')
  try {
    const prefix = Buffer.alloc(Math.min(file.size, 5 * 1024 * 1024))
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0)
    return await persistMediaUpload(
      payload,
      config,
      { ...input, bytes: prefix.subarray(0, bytesRead) },
      file.size,
      file,
      undefined,
      undefined,
      sourceUploadSessionId,
    )
  } finally {
    await handle.close()
  }
}

type ReviewedSource = {
  kind: 'image' | 'audio' | 'video'
  mimeType: string
  extension: string
  width?: number
  height?: number
  source: string
  private?: boolean
  durationSeconds?: number
}

/** Copies a reviewed Creator Studio derivative into the canonical media library. */
export function persistReviewedCreatorMedia(
  payload: Payload,
  config: AppConfig,
  input: Omit<Parameters<typeof uploadMedia>[2], 'bytes'>,
  file: { filename: string; size: number; checksum: string },
  source: ReviewedSource,
) {
  return persistMediaUpload(
    payload,
    config,
    { ...input, bytes: new Uint8Array() },
    file.size,
    file,
    source,
  )
}

async function persistMediaUpload(
  payload: Payload,
  config: AppConfig,
  input: Parameters<typeof uploadMedia>[2],
  size: number,
  file?: { filename: string; checksum: string },
  reviewed?: ReviewedSource,
  provenance?: OpenMediaProvenance,
  sourceUploadSessionId?: string,
) {
  const title = cleanText(input.title, 'Media title', 180)
  if (!title) throw new MediaWorkflowError('A media title is required.')
  const altText = cleanText(input.altText, 'Alt text', 500)
  const caption = cleanText(input.caption, 'Caption', 2_000)
  if (size > config.storage.maxUploadBytes)
    throw new MediaWorkflowError('Media exceeds the configured upload limit.', 413)
  let inspection
  try {
    inspection = reviewed ? { ...reviewed, sha256: file!.checksum } : inspectMedia(input.bytes)
    if (file) inspection.sha256 = file.checksum
  } catch (error) {
    throw new MediaWorkflowError(
      error instanceof Error ? error.message : 'Unsupported or corrupt media file.',
      415,
    )
  }
  if (inspection.mimeType === 'text/vtt' || inspection.mimeType === 'image/svg+xml') {
    if (size !== input.bytes.byteLength)
      throw new MediaWorkflowError('Text media exceeds the safe validation limit.', 413)
    if (inspection.mimeType === 'text/vtt') validateWebVtt(input.bytes)
  }
  const audioMetadata =
    inspection.kind === 'audio' && !reviewed
      ? inspectAudioMetadata(input.bytes, file && { sizeBytes: size, checksum: inspection.sha256 })
      : undefined
  if (
    input.focalPoint &&
    (input.focalPoint.x < 0 ||
      input.focalPoint.x > 1 ||
      input.focalPoint.y < 0 ||
      input.focalPoint.y > 1)
  )
    throw new MediaWorkflowError('Focal point coordinates must be between 0 and 1.')
  const rights = provenance && {
    source: provenance.source,
    creatorCredit: cleanText(provenance.creatorCredit, 'Creator credit', 500) || null,
    copyrightOwner: cleanText(provenance.copyrightOwner, 'Copyright owner', 500) || null,
    license: cleanText(provenance.license, 'License', 300),
    licenseType: provenance.licenseType,
    licenseUrl: cleanText(provenance.licenseUrl, 'License URL', 2000) || null,
    rightsSourceUrl: cleanText(provenance.rightsSourceUrl, 'Rights source URL', 2000) || null,
    ...(provenance.fingerprint
      ? { customMetadata: { openMediaImportFingerprint: provenance.fingerprint } }
      : {}),
  }
  const key = mediaObjectKey(input.scope.siteId, inspection.extension)
  const storage = mediaStorage(config)
  const put = async (object: string) => {
    try {
      if (file)
        await storage.putFile(object, file.filename, inspection.mimeType, size, file.checksum)
      else await storage.put(object, input.bytes, inspection.mimeType)
    } catch (error) {
      if (error instanceof MediaCapacityError) throw new MediaWorkflowError(error.message, 507)
      throw error
    }
  }
  // A blob is the physical object; an asset is the editorial identity. Dedup is
  // deliberately site-scoped so one tenant cannot infer another tenant's files.
  const known = await payload
    .find({
      collection: 'media-blobs',
      where: {
        and: [
          { site: { equals: input.scope.siteId } },
          { checksum: { equals: inspection.sha256 } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => ({ docs: [] as Doc[] }))
  let blob = (known.docs as unknown as Doc[])[0]
  let wroteObject = false
  if (!blob) {
    await put(key)
    wroteObject = true
    try {
      blob = (await payload.create({
        collection: 'media-blobs',
        overrideAccess: true,
        data: {
          site: input.scope.siteId,
          publication: input.scope.publicationId ?? null,
          space: input.scope.spaceId ?? null,
          checksum: inspection.sha256,
          storageKey: key,
          storageProvider: storage.provider,
          mimeType: inspection.mimeType,
          sizeBytes: size,
          state: 'ready',
        },
      } as never)) as unknown as Doc
    } catch (error) {
      await storage.remove(key).catch(() => undefined)
      // A concurrent upload may have won the per-site checksum race.
      const concurrent = await payload
        .find({
          collection: 'media-blobs',
          where: {
            and: [
              { site: { equals: input.scope.siteId } },
              { checksum: { equals: inspection.sha256 } },
            ],
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => ({ docs: [] as Doc[] }))
      blob = (concurrent.docs as unknown as Doc[])[0]
      if (!blob) throw error
      wroteObject = false
    }
  } else {
    const exists = file
      ? await storage.exists(String(blob.storageKey)).catch(() => false)
      : await storage.get(String(blob.storageKey)).then(Boolean, () => false)
    if (!exists) await put(String(blob.storageKey))
  }
  // CARP-04: with demand-driven scheduling on, a raster image's
  // publication-class renditions are queued at intake and the asset is
  // not 'ready' until they exist — `processAssetVariants` writes the
  // terminal state when the queued work completes. Flag off, the asset
  // is created 'ready' exactly as before.
  const willQueueVariants =
    inspection.kind === 'image' &&
    inspection.mimeType !== 'image/svg+xml' &&
    typeof payload.jobs?.queue === 'function'
  const intakeKeys = willQueueVariants ? intakeRecipeKeys() : undefined
  try {
    const asset = await payload.create({
      collection: 'media-assets',
      overrideAccess: true,
      ...(sourceUploadSessionId
        ? { context: { canonicalUploadSessionId: sourceUploadSessionId } }
        : {}),
      data: {
        ...(sourceUploadSessionId ? { sourceUploadSessionId } : {}),
        site: input.scope.siteId,
        publication: input.scope.publicationId ?? null,
        space: input.scope.spaceId ?? null,
        owner: id(input.user?.member) || null,
        title,
        kind: inspection.kind,
        storageLocation: String(blob.storageKey),
        storageProvider: storage.provider,
        originalBlob: blob.id,
        originalFilename: cleanText(input.originalFilename, 'Original filename', 255) || null,
        mimeType: inspection.mimeType,
        sizeBytes: size,
        width: inspection.width,
        height: inspection.height,
        durationSeconds: audioMetadata?.durationSeconds ?? reviewed?.durationSeconds,
        audioMetadata: audioMetadata
          ? {
              ...audioMetadata,
              mimeType: inspection.mimeType,
              sizeBytes: size,
              checksum: inspection.sha256,
            }
          : undefined,
        checksum: inspection.sha256,
        altText: altText || null,
        caption: caption || null,
        ...(reviewed ? { source: reviewed.source } : {}),
        ...rights,
        ...(input.focalPoint ? { focalPoint: input.focalPoint } : {}),
        retentionMode: 'permanent',
        retentionHold: 'none',
        removeFromDiscovery: false,
        processingState: intakeKeys ? 'processing' : 'ready',
        publicPolicy: reviewed?.private ? 'private' : 'published-use',
      },
    } as never)
    if (willQueueVariants) {
      // The original is committed and remains private before any expensive
      // decode starts.  Variant work is durable and worker-owned.
      const queued = await queueAssetVariantGeneration(payload, {
        assetId: String((asset as unknown as Doc).id),
        recipeKeys: intakeKeys,
      }).catch(() => null)
      if (!queued && intakeKeys) {
        // Admission refused or the queue was unavailable: no job exists,
        // so restore the pre-CARP-04 observable state instead of leaving
        // the asset stranded in 'processing'. The missing publication
        // renditions stay visible through the derivative status surface
        // (they report as deferred, never silently ready).
        await payload
          .update({
            collection: 'media-assets',
            id: String((asset as unknown as Doc).id),
            overrideAccess: true,
            data: { processingState: 'ready' },
          } as never)
          .catch(() => undefined)
      }
    }
    return asset
  } catch (error) {
    if (wroteObject) {
      await storage.remove(key).catch(() => undefined)
      if (payload.delete)
        await payload
          .delete({ collection: 'media-blobs', id: blob.id, overrideAccess: true } as never)
          .catch(() => undefined)
    }
    throw error
  }
}

export async function attachMediaToContent(
  payload: Payload,
  user: Doc | null | undefined,
  input: {
    scope: TeamScope
    mediaId: string
    contentId: string
    purpose?: 'hero' | 'inline'
    field?: string
  },
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const [media, content] = await Promise.all([
    payload.findByID({
      collection: 'media-assets',
      id: input.mediaId,
      depth: 0,
      overrideAccess: true,
    } as never) as unknown as Promise<Doc>,
    payload.findByID({
      collection: 'content',
      id: input.contentId,
      depth: 0,
      overrideAccess: true,
    } as never) as unknown as Promise<Doc>,
  ])
  if (id(media.site) !== input.scope.siteId || id(content.site) !== input.scope.siteId)
    throw new MediaWorkflowError('Cross-site media attachment is not allowed.', 403)
  if (
    media.retentionMode === 'tombstone' ||
    media.processingState === 'quarantined' ||
    media.processingState === 'failed'
  ) {
    throw new MediaWorkflowError(
      'Tombstoned, quarantined, or failed media cannot be attached to content.',
      409,
    )
  }
  const purpose = input.purpose ?? 'hero'
  const field = input.field ?? (purpose === 'hero' ? 'heroMedia' : 'inline')
  let updated = content
  if (purpose === 'hero') {
    updated = (await payload.update({
      collection: 'content',
      id: input.contentId,
      overrideAccess: true,
      data: { heroMedia: input.mediaId },
    } as never)) as unknown as Doc
  } else if (content.body && typeof content.body === 'object' && !Array.isArray(content.body)) {
    const existingBody = content.body as Doc
    const existingAttachments = Array.isArray(existingBody.attachments)
      ? existingBody.attachments.map(id).filter(Boolean)
      : []
    if (!existingAttachments.includes(input.mediaId)) {
      updated = ((await payload
        .update({
          collection: 'content',
          id: input.contentId,
          overrideAccess: true,
          data: {
            body: {
              ...existingBody,
              attachments: [...existingAttachments, input.mediaId],
            },
          },
        } as never)
        .catch(() => content)) ?? content) as unknown as Doc
    }
  }
  const usageKey =
    purpose === 'hero'
      ? `content:${input.contentId}:hero`
      : `content:${input.contentId}:${field}:${input.mediaId}`
  const data = {
    site: input.scope.siteId,
    media: input.mediaId,
    usageKey,
    usedBy: { relationTo: 'content', value: input.contentId },
    purpose,
    replaceGlobally: true,
    approvedForPublic: true,
    targetType: 'content',
    targetId: input.contentId,
    field,
    lifecycle: ['published', 'updated'].includes(String(content.status))
      ? 'public'
      : String(content.status) === 'scheduled'
        ? 'scheduled'
        : 'draft',
    publication: id(content.publication) || null,
    lastReconciledAt: new Date().toISOString(),
  }
  await recordMediaUsage(payload, data)
  // CARP-04: attaching an image to content is the editorial demand
  // signal for its publication + editorial renditions. Queue exactly
  // that set through the guarded admission path; the in-lock
  // idempotency dedupe collapses concurrent attaches/publishes onto a
  // single job, and PERF-10 reuse means already-ready renditions are
  // never re-encoded. Optional recipes are never implied by content
  // use. Best-effort by design: the attach itself already succeeded,
  // and a refused queue leaves the derivatives visibly deferred in the
  // derivative status surface.
  const demandedKeys = contentRecipeKeysForDemand()
  if (
    demandedKeys &&
    media.kind === 'image' &&
    !String(media.mimeType || '').includes('svg') &&
    typeof payload.jobs?.queue === 'function'
  ) {
    await queueAssetVariantGeneration(payload, {
      assetId: input.mediaId,
      recipeKeys: demandedKeys,
    }).catch(() => undefined)
  }
  return updated
}

export async function replaceMedia(
  payload: Payload,
  config: AppConfig,
  input: Parameters<typeof uploadMedia>[2] & {
    replacedMediaId: string
    mode?: ReplacementMode
    usageIds?: string[]
    reason?: string
  },
) {
  const pool = (payload as any)?.db?.pool as
    | {
        connect?: () => Promise<{
          query: (sql: string, values?: unknown[]) => Promise<unknown>
          release: () => void
        }>
      }
    | undefined
  if (!pool?.connect) {
    return replaceMediaUnlocked(payload, config, input)
  }

  const client = await pool.connect()
  const lockKey = `media-replacement:${input.scope.siteId}:${input.replacedMediaId}`
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey])
    return await replaceMediaUnlocked(payload, config, input)
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey])
    } finally {
      client.release()
    }
  }
}

async function replaceMediaUnlocked(
  payload: Payload,
  config: AppConfig,
  input: Parameters<typeof uploadMedia>[2] & {
    replacedMediaId: string
    mode?: ReplacementMode
    usageIds?: string[]
    reason?: string
  },
) {
  await assertMediaPermission(payload, input.user, input.scope, 'content.edit')
  const original = (await payload.findByID({
    collection: 'media-assets',
    id: input.replacedMediaId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Doc
  if (id(original.site) !== input.scope.siteId)
    throw new MediaWorkflowError('Cross-site replacement is not allowed.', 403)
  if (original.retentionMode === 'tombstone')
    throw new MediaWorkflowError('Tombstoned media cannot be replaced.', 409)
  const mode = input.mode ?? 'new-asset'
  if (mode === 'all-usages' && original.replaceGloballyWith)
    throw new MediaWorkflowError(
      'This asset already has a replacement version. Refresh Media before saving again.',
      409,
    )
  let nextInspection
  try {
    nextInspection = inspectMedia(input.bytes)
  } catch (error) {
    throw new MediaWorkflowError(
      error instanceof Error ? error.message : 'Unsupported or corrupt media file.',
      415,
    )
  }
  if (
    (mode === 'all-usages' || mode === 'selected-usages') &&
    original.kind &&
    nextInspection.kind !== original.kind
  ) {
    throw new MediaWorkflowError(
      `Unsafe replacement refused: cannot replace ${String(original.kind)} asset with ${nextInspection.kind} in ${mode} mode.`,
      409,
    )
  }
  const impact = await previewReplacementImpact(
    payload,
    input.scope.siteId,
    input.replacedMediaId,
    input.usageIds,
  )
  const matchedUsages =
    mode === 'selected-usages'
      ? impact.usages.filter((item) => input.usageIds?.includes(item.id))
      : []
  if (mode === 'selected-usages') {
    if (!input.usageIds?.length)
      throw new MediaWorkflowError('Choose at least one usage to rewire.', 400)
    if (matchedUsages.length !== input.usageIds.length)
      throw new MediaWorkflowError(
        'One or more selected usages do not belong to this media asset.',
        409,
      )
  }
  const uploadedReplacement = (await uploadMedia(payload, config, input)) as unknown as Doc
  const inherited = inheritedReplacementMetadata(original)
  if (input.caption !== undefined) {
    inherited.caption = cleanText(input.caption, 'Caption', 2_000) || null
  }
  const replacement = ((await payload.update({
    collection: 'media-assets',
    id: uploadedReplacement.id,
    overrideAccess: true,
    data: inherited,
  } as never)) ?? uploadedReplacement) as unknown as Doc
  if (mode === 'all-usages')
    await payload.update({
      collection: 'media-assets',
      id: original.id,
      overrideAccess: true,
      data: { replaceGloballyWith: replacement.id },
    } as never)
  if (mode === 'selected-usages') {
    for (const usage of matchedUsages) {
      await payload.update({
        collection: 'media-usages',
        id: usage.id,
        data: { media: replacement.id, lastReconciledAt: new Date().toISOString() },
        overrideAccess: true,
      } as never)
      if (
        usage.targetType === 'content' &&
        (usage.field === 'heroMedia' || usage.field === 'hero') &&
        usage.targetId
      ) {
        await payload
          .update({
            collection: 'content',
            id: usage.targetId,
            data: { heroMedia: replacement.id },
            overrideAccess: true,
          } as never)
          .catch(() => undefined)
      }
    }
  }
  await payload.create({
    collection: 'media-asset-versions',
    overrideAccess: true,
    data: {
      site: input.scope.siteId,
      publication: input.scope.publicationId ?? null,
      space: input.scope.spaceId ?? null,
      asset: replacement.id,
      replacesAsset: original.id,
      versionLabel: `replacement-${new Date().toISOString()}`,
      mode,
      replacedUsageIds: input.usageIds ?? [],
      impactCount:
        mode === 'new-asset'
          ? 0
          : mode === 'selected-usages'
            ? matchedUsages.length
            : impact.usages.length,
      reason: cleanText(input.reason, 'Replacement reason', 1000) || null,
    },
  } as never)
  // uploadMedia already queued this immutable asset's variants. Enqueuing it
  // again here races the same asset's rendition records in parallel workers.
  return replacement
}

/** Preview is deliberately required before rewiring; it never changes a usage. */
export async function previewReplacementImpact(
  payload: Payload,
  siteId: string,
  mediaId: string,
  selectedIds?: string[],
) {
  const result = await payload.find({
    collection: 'media-usages',
    where: { and: [{ site: { equals: siteId } }, { media: { equals: mediaId } }] },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never)
  const usages = (result.docs as unknown as Doc[]).map((usage) => ({
    id: id(usage.id),
    targetType: String(usage.targetType ?? ''),
    targetId: String(usage.targetId ?? ''),
    field: String(usage.field ?? ''),
    slot: String(usage.slot ?? ''),
    lifecycle: String(usage.lifecycle ?? 'draft'),
    selected: Boolean(selectedIds?.includes(id(usage.id))),
  }))
  return {
    usages,
    affected: selectedIds ? usages.filter((item) => item.selected).length : usages.length,
  }
}

export const mediaRightsIssue = (media: DamMetadata, now = new Date()) => {
  if (media.rightsStatus && media.rightsStatus !== 'approved') return 'Rights approval is required.'
  if (media.rightsExpiresAt && new Date(media.rightsExpiresAt) <= now)
    return 'Media rights have expired.'
  if (media.embargoUntil && new Date(media.embargoUntil) > now) return 'Media is under embargo.'
  return undefined
}

/** Used by release and distribution callers before a new public reference is created. */
export const assertMediaPublishable = (media: DamMetadata, now = new Date()) => {
  const issue = mediaRightsIssue(media, now)
  if (issue) throw new MediaWorkflowError(issue, 409)
}

/** Resolve and validate every explicit asset before a release/distribution mutation. */
export async function assertMediaIdsPublishable(payload: Payload, mediaIds: readonly string[]) {
  for (const mediaId of mediaIds) {
    const media = (await payload.findByID({
      collection: 'media-assets',
      id: mediaId,
      depth: 0,
      overrideAccess: true,
    } as never)) as unknown as DamMetadata
    assertMediaPublishable(media)
  }
}

/** Small, actionable governance queue; no enterprise review workflow is required to use it. */
export async function mediaGovernanceDashboard(payload: Payload, siteId: string, now = new Date()) {
  const [assetsResult, usagesResult] = await Promise.all([
    payload.find({
      collection: 'media-assets',
      where: { site: { equals: siteId } },
      limit: 1000,
      depth: 0,
      overrideAccess: true,
    } as never),
    payload.find({
      collection: 'media-usages',
      where: { site: { equals: siteId } },
      limit: 1000,
      depth: 0,
      overrideAccess: true,
    } as never),
  ])
  const assets = assetsResult.docs as unknown as Doc[]
  const usages = usagesResult.docs as unknown as Doc[]
  const used = new Set(usages.map((usage) => id(usage.media)))
  const duplicates = new Map<string, number>()
  for (const asset of assets)
    duplicates.set(
      String(asset.checksum ?? ''),
      (duplicates.get(String(asset.checksum ?? '')) ?? 0) + 1,
    )
  const expiringWindow = new Date(now.valueOf() + 30 * 86_400_000)
  const ids = (predicate: (asset: Doc) => boolean) =>
    assets.filter(predicate).map((asset) => id(asset.id))
  const incidents = await findIfRegistered<Doc>(payload, {
    collection: 'media-governance-incidents' as never,
    where: { and: [{ site: { equals: siteId } }, { status: { in: ['open', 'investigating'] } }] },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  return {
    missingAlt: ids((asset) => asset.kind === 'image' && !String(asset.altText ?? '').trim()),
    missingCredit: ids((asset) => !String(asset.creatorCredit ?? asset.credits ?? '').trim()),
    expiringRights: ids(
      (asset) =>
        Boolean(asset.rightsExpiresAt) && new Date(String(asset.rightsExpiresAt)) <= expiringWindow,
    ),
    unusedOrOrphan: ids((asset) => !used.has(id(asset.id))),
    processingFailures: ids((asset) => asset.processingState === 'failed'),
    exactDuplicates: ids((asset) => (duplicates.get(String(asset.checksum ?? '')) ?? 0) > 1),
    highImpactReplacements: usages
      .filter((usage) => usage.lifecycle === 'public' && Boolean(usage.replaceGlobally))
      .map((usage) => id(usage.media)),
    incidents: incidents.docs.map((incident) => ({
      id: id(incident.id),
      assetId: id(incident.asset),
      summary: String(incident.summary ?? ''),
      status: String(incident.status ?? 'open'),
    })),
  }
}

/** Release-time graph gate: validates every reconciled editorial/layout/SEO/distribution reference, not just hero media. */
export async function assertUsageTargetsPublishable(
  payload: Payload,
  targetIds: readonly string[],
) {
  if (!targetIds.length) return
  const result = await payload.find({
    collection: 'media-usages',
    where: { targetId: { in: [...new Set(targetIds)] } },
    depth: 0,
    limit: 5000,
    overrideAccess: true,
  } as never)
  await assertMediaIdsPublishable(payload, [
    ...new Set((result.docs as unknown as Doc[]).map((usage) => id(usage.media)).filter(Boolean)),
  ])
}

type UsageCandidate = {
  usageKey: string
  mediaId: string
  usedBy: { relationTo: string; value: string }
  targetType: string
  targetId: string
  targetRevision?: string
  field: string
  slot?: string
  lifecycle: MediaLifecycle
  publication?: string | null
  channel?: string | null
  purpose: 'hero' | 'inline' | 'layout' | 'theme' | 'seo' | 'distribution'
}

const mediaReferenceKeys = new Set([
  'heroMedia',
  'media',
  'mediaId',
  'image',
  'imageId',
  'socialImage',
  'seoImage',
  'attachment',
  'attachments',
])

/** Extract only relationship-shaped media values; arbitrary UUID text is never treated as a use. */
function referencedMedia(
  value: unknown,
  field = '',
  found: Array<{ id: string; field: string }> = [],
) {
  if (Array.isArray(value)) {
    for (const child of value) referencedMedia(child, field, found)
    return found
  }
  if (!value || typeof value !== 'object') return found
  const relationship = value as Doc
  if (
    relationship.relationTo === 'media-assets' ||
    (relationship.type === 'upload' && !relationship.relationTo)
  ) {
    const mediaId = id(relationship.value)
    if (mediaId) found.push({ id: mediaId, field: 'lexical.media' })
  }
  for (const [key, child] of Object.entries(value as Doc)) {
    if (mediaReferenceKeys.has(key)) {
      const values = Array.isArray(child) ? child : [child]
      for (const item of values) {
        const valueId = id(item)
        if (valueId) found.push({ id: valueId, field: key })
      }
    }
    if (child && typeof child === 'object') referencedMedia(child, key, found)
  }
  return found
}

const contentMediaReferences = (record: Doc, document?: unknown) =>
  referencedMedia({
    heroMedia: record.heroMedia,
    body: document === undefined ? record.body : undefined,
    richText: record.richText,
    seoImage: record.seoImage,
    seoOverride: record.seoOverride,
    socialOverride: record.socialOverride,
    document,
  })

/** Publication validates pinned immutable document and current canonical
 * metadata, not an eventually refreshed or truncated DAM index. Separately
 * authored usage rows remain obligations. The caller can lock assets in
 * the publication transaction. */
export async function assertScopedEditorialMediaPublishable(
  payload: Payload,
  input: { siteId: string; content: Doc; articleId: string; revisionDocument: unknown },
  lockAsset?: (assetId: string) => Promise<boolean>,
) {
  const contentId = id(input.content.id)
  if (!input.siteId || id(input.content.site) !== input.siteId || !contentId)
    throw new MediaWorkflowError('Publication media scope is unavailable.', 409)
  const usages = await payload.find({
    collection: 'media-usages',
    where: {
      and: [{ site: { equals: input.siteId } }, { targetId: { in: [input.articleId, contentId] } }],
    },
    depth: 0,
    limit: 5001,
    pagination: false,
    overrideAccess: true,
  })
  if (usages.docs.length > 5000)
    throw new MediaWorkflowError('Publication media obligations exceed the review limit.', 409)
  const ids = new Set(
    contentMediaReferences(input.content, input.revisionDocument).map((ref) => ref.id),
  )
  const inspect = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const child of value) inspect(child)
      return
    }
    if (!value || typeof value !== 'object') return
    const record = value as Doc
    if (record.relationTo === 'media-assets' || (record.type === 'upload' && !record.relationTo)) {
      if (!id(record.value))
        throw new MediaWorkflowError('Publication media reference is unavailable.', 409)
    }
    for (const child of Object.values(record)) inspect(child)
  }
  inspect(input.revisionDocument)
  for (const usage of usages.docs) {
    // The exact current/pinned document replaces stale reconciler-owned
    // content projections; retain manually authored and other obligations.
    if (
      !String(usage.usageKey).startsWith('dam:content:' + contentId + ':') &&
      !String(usage.usageKey).startsWith(
        'editorial-published:' + input.siteId + ':' + contentId + ':',
      )
    ) {
      const assetId = id(usage.media)
      if (!assetId) throw new MediaWorkflowError('Publication media reference is unavailable.', 409)
      ids.add(assetId)
    }
  }
  if (ids.size > 5000)
    throw new MediaWorkflowError('Publication media obligations exceed the review limit.', 409)
  const verified = new Set<string>()
  for (const head of [...ids].sort()) {
    let currentId = head
    const seen = new Set<string>()
    for (let hops = 0; currentId; hops++) {
      if (verified.has(currentId)) break
      if (
        hops >= replacementLimit ||
        seen.has(currentId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(currentId)
      )
        throw new MediaWorkflowError('Publication media reference is unavailable.', 409)
      seen.add(currentId)
      if (lockAsset && !(await lockAsset(currentId)))
        throw new MediaWorkflowError('Publication media reference is unavailable.', 409)
      const asset = await payload
        .findByID({ collection: 'media-assets', id: currentId, depth: 0, overrideAccess: true })
        .catch(() => null)
      if (!asset || id(asset.site) !== input.siteId)
        throw new MediaWorkflowError('Publication media reference is unavailable.', 409)
      assertMediaPublishable(asset as DamMetadata)
      if (
        (input.content.visibility === 'public' || input.content.visibility === 'unlisted') &&
        !publicMediaPolicyAllows(asset as unknown as Doc)
      )
        throw new MediaWorkflowError('Publication media is not eligible for public delivery.', 409)
      currentId = id(asset.replaceGloballyWith)
    }
    for (const checked of seen) verified.add(checked)
  }
}

/** Index only the exact committed editorial snapshot, in the same transaction
 * as its public pointer. This is a reusable DAM usage, not a second authority. */
export async function recordPublishedEditorialMedia(
  payload: Payload,
  input: { siteId: string; content: Doc; revisionId: string; revisionDocument: unknown },
) {
  const contentId = id(input.content.id)
  if (!contentId || id(input.content.site) !== input.siteId)
    throw new MediaWorkflowError('Publication media scope is unavailable.', 409)
  const prefix = 'editorial-published:' + input.siteId + ':' + contentId + ':'
  const existing = await payload.find({
    collection: 'media-usages',
    where: { and: [{ site: { equals: input.siteId } }, { targetId: { equals: contentId } }] },
    limit: 5001,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs.length > 5000)
    throw new MediaWorkflowError('Publication media obligations exceed the review limit.', 409)
  const refs = contentMediaReferences(input.content, input.revisionDocument)
  const wanted = new Set<string>()
  for (const assetId of [...new Set(refs.map((ref) => ref.id))].sort()) {
    const usageKey = prefix + assetId
    wanted.add(usageKey)
    await recordMediaUsage(
      payload,
      {
        site: input.siteId,
        media: assetId,
        usageKey,
        usedBy: { relationTo: 'content', value: contentId },
        targetType: 'content',
        targetId: contentId,
        targetRevision: input.revisionId,
        field: 'published-editorial',
        purpose: 'inline',
        lifecycle: 'public',
        approvedForPublic: input.content.visibility === 'public',
        replaceGlobally: false,
        lastReconciledAt: new Date().toISOString(),
      },
      { siteId: input.siteId, targetId: contentId },
    )
  }
  for (const row of existing.docs) {
    if (row.usageKey.startsWith(prefix) && !wanted.has(row.usageKey))
      await payload.delete({ collection: 'media-usages', id: row.id, overrideAccess: true })
  }
}

const lifecycleFor = (status: unknown): MediaLifecycle =>
  ['published', 'updated', 'released'].includes(String(status))
    ? 'public'
    : ['scheduled', 'queued', 'publishing'].includes(String(status))
      ? 'scheduled'
      : 'draft'

/**
 * Rebuild the materialized graph from canonical records. It deliberately has no automatic
 * replacement/merge behavior: it only creates, refreshes, or removes stale graph projections.
 */
export async function reconcileMediaUsages(payload: Payload, siteId: string, now = new Date()) {
  const candidates: UsageCandidate[] = []
  const add = (
    record: Doc,
    relationTo: string,
    targetType: string,
    purpose: UsageCandidate['purpose'],
    refs: Array<{ id: string; field: string }>,
    channel?: string | null,
  ) => {
    const targetId = id(record.id)
    const lifecycle = lifecycleFor(record.status)
    for (const ref of refs) {
      const usageKey = `dam:${relationTo}:${targetId}:${ref.field}:${ref.id}`
      candidates.push({
        usageKey,
        mediaId: ref.id,
        usedBy: { relationTo, value: targetId },
        targetType,
        targetId,
        targetRevision: record.revision ? String(record.revision) : undefined,
        field: ref.field,
        lifecycle,
        publication: id(record.publication) || null,
        channel: channel ?? null,
        purpose,
      })
    }
  }
  const [content, layouts, variants] = await Promise.all([
    findIfRegistered<Doc>(payload, {
      collection: 'content',
      where: { site: { equals: siteId } },
      depth: 0,
      limit: 1001,
      overrideAccess: true,
    } as never),
    findIfRegistered<Doc>(payload, {
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      depth: 0,
      limit: 1001,
      overrideAccess: true,
    } as never),
    findIfRegistered<Doc>(payload, {
      collection: 'social-network-variants' as never,
      where: {
        and: [{ 'draft.site': { equals: siteId } }, { 'account.site': { equals: siteId } }],
      },
      depth: 1,
      limit: 1001,
      overrideAccess: true,
    } as never),
  ])
  for (const record of content.docs) {
    const refs = contentMediaReferences(record)
    add(record, 'content', 'content', 'inline', refs)
  }
  for (const record of layouts.docs) {
    const refs = referencedMedia({
      blocks: record.blocks,
      publishedPresentation: record.publishedPresentation,
    })
    add(record, 'page-layouts', 'page-layout', 'layout', refs)
  }
  for (const record of variants.docs) {
    const refs = referencedMedia({ attachments: record.attachments })
    add(
      record,
      'social-network-variants',
      'social-network-variant',
      'distribution',
      refs,
      String(record.network ?? ''),
    )
  }
  const existing = await payload.find({
    collection: 'media-usages',
    where: { site: { equals: siteId } },
    limit: 5001,
    depth: 0,
    overrideAccess: true,
  } as never)
  const scanned = content.docs.length + layouts.docs.length + variants.docs.length
  if (
    [content, layouts, variants].some((result) => result.docs.length > 1000) ||
    existing.docs.length > 5000
  )
    return {
      scanned,
      created: 0,
      updated: 0,
      removed: 0,
      failures: [
        {
          key: 'bounded-site-reconciliation',
          error: 'Site usage graph exceeds the current reconciliation limit; no rows changed.',
        },
      ],
    }
  const byKey = new Map(
    (existing.docs as unknown as Doc[]).map((row) => [String(row.usageKey), row]),
  )
  const wanted = new Set(candidates.map((candidate) => candidate.usageKey))
  let created = 0
  let updated = 0
  let removed = 0
  const failures: Array<{ key: string; error: string }> = []
  for (const candidate of candidates) {
    const data = {
      site: siteId,
      media: candidate.mediaId,
      usageKey: candidate.usageKey,
      usedBy: candidate.usedBy,
      targetType: candidate.targetType,
      targetId: candidate.targetId,
      targetRevision: candidate.targetRevision ?? null,
      field: candidate.field,
      slot: candidate.slot ?? null,
      lifecycle: candidate.lifecycle,
      publication: candidate.publication ?? null,
      channel: candidate.channel ?? null,
      purpose: candidate.purpose,
      approvedForPublic: candidate.lifecycle === 'public',
      replaceGlobally: false,
      lastReconciledAt: now.toISOString(),
    }
    try {
      const prior = byKey.get(candidate.usageKey)
      if (prior) {
        await payload.update({
          collection: 'media-usages',
          id: prior.id,
          data,
          overrideAccess: true,
        } as never)
        updated++
      } else {
        await payload.create({ collection: 'media-usages', data, overrideAccess: true } as never)
        created++
      }
    } catch (error) {
      failures.push({
        key: candidate.usageKey,
        error: error instanceof Error ? error.message : 'Write failed.',
      })
    }
  }
  // Only delete records owned by this reconciler. Hand-authored legacy usages remain untouched.
  for (const row of failures.length ? [] : (existing.docs as unknown as Doc[])) {
    const key = String(row.usageKey ?? '')
    if (!key.startsWith('dam:') || wanted.has(key)) continue
    try {
      await payload.delete({
        collection: 'media-usages',
        id: row.id,
        overrideAccess: true,
      } as never)
      removed++
    } catch (error) {
      failures.push({ key, error: error instanceof Error ? error.message : 'Delete failed.' })
    }
  }
  return {
    scanned: content.docs.length + layouts.docs.length + variants.docs.length,
    created,
    updated,
    removed,
    failures,
  }
}

export async function createPublicMediaIncidents(
  payload: Payload,
  siteId: string,
  now = new Date(),
) {
  const dashboard = await mediaGovernanceDashboard(payload, siteId, now)
  const risky = new Set([...dashboard.expiringRights, ...dashboard.processingFailures])
  const open = new Set(dashboard.incidents.map((incident) => incident.assetId))
  let created = 0
  for (const assetId of risky) {
    if (open.has(assetId)) continue
    const uses = (await payload.find({
      collection: 'media-usages',
      where: {
        and: [
          { site: { equals: siteId } },
          { media: { equals: assetId } },
          { lifecycle: { equals: 'public' } },
        ],
      },
      depth: 0,
      limit: 500,
      overrideAccess: true,
    } as never)) as unknown as { docs: Doc[] }
    if (!uses.docs.length) continue
    await payload.create({
      collection: 'media-governance-incidents' as never,
      data: {
        site: siteId,
        asset: assetId,
        summary: 'Public media requires governance remediation',
        reason: dashboard.processingFailures.includes(assetId)
          ? 'Media processing failed.'
          : 'Rights have expired or are expiring.',
        status: 'open',
        affectedUsageIds: uses.docs.map((usage) => id(usage.id)),
        openedAt: now.toISOString(),
        audit: [
          { action: 'incident.opened', at: now.toISOString(), source: 'media-reconciliation' },
        ],
      },
      overrideAccess: true,
    } as never)
    created++
  }
  return { created }
}

export type MediaBulkAction = 'tag' | 'move' | 'metadata' | 'archive' | 'export'
type BulkInput = {
  scope: TeamScope
  assetIds: string[]
  action: MediaBulkAction
  tagIds?: string[]
  collectionIds?: string[]
  metadata?: DamMetadata
}

/** Bulk edits are independently authorized per asset and return a usable partial-failure/undo report. */
export async function bulkMediaOperation(
  payload: Payload,
  user: Doc | null | undefined,
  input: BulkInput,
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const requested = [...new Set(input.assetIds.filter(Boolean))].slice(0, 100)
  if (!requested.length) throw new MediaWorkflowError('Select at least one media asset.')
  const successes: Array<{ id: string; undo: Record<string, unknown> }> = []
  const failures: Array<{ id: string; error: string }> = []
  const exported: Doc[] = []
  for (const assetId of requested) {
    try {
      const asset = (await payload.findByID({
        collection: 'media-assets',
        id: assetId,
        depth: 0,
        overrideAccess: true,
      } as never)) as unknown as Doc
      if (id(asset.site) !== input.scope.siteId)
        throw new MediaWorkflowError('Cross-site media operation is not allowed.', 403)
      if (input.action === 'export') {
        exported.push({
          id: id(asset.id),
          title: asset.title,
          mimeType: asset.mimeType,
          checksum: asset.checksum,
          tags: asset.tags ?? [],
          collections: asset.collections ?? [],
          rightsStatus: asset.rightsStatus,
          rightsExpiresAt: asset.rightsExpiresAt ?? null,
          usageRestrictions: asset.usageRestrictions ?? null,
        })
        successes.push({ id: assetId, undo: {} })
        continue
      }
      const data: Doc = {}
      if (input.action === 'tag') data.tags = [...new Set(input.tagIds ?? [])]
      if (input.action === 'move') data.collections = [...new Set(input.collectionIds ?? [])]
      if (input.action === 'metadata') {
        if (!input.metadata)
          throw new MediaWorkflowError('Metadata is required for this bulk operation.')
        for (const [key, value] of Object.entries(input.metadata))
          if (value !== undefined) data[key] = value
      }
      if (input.action === 'archive') {
        data.retentionMode = 'archive'
        data.removeFromDiscovery = true
      }
      const undo: Doc = {}
      for (const key of Object.keys(data)) undo[key] = asset[key]
      await payload.update({
        collection: 'media-assets',
        id: assetId,
        data,
        overrideAccess: true,
      } as never)
      successes.push({ id: assetId, undo })
    } catch (error) {
      failures.push({
        id: assetId,
        error: error instanceof Error ? error.message : 'Operation failed.',
      })
    }
  }
  return { action: input.action, requested: requested.length, successes, failures, exported }
}

export async function undoBulkMediaOperation(
  payload: Payload,
  user: Doc | null | undefined,
  input: { scope: TeamScope; operations: Array<{ id: string; undo: Record<string, unknown> }> },
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const restored: string[] = []
  const failures: Array<{ id: string; error: string }> = []
  for (const operation of input.operations.slice(0, 100)) {
    try {
      const asset = (await payload.findByID({
        collection: 'media-assets',
        id: operation.id,
        depth: 0,
        overrideAccess: true,
      } as never)) as unknown as Doc
      if (id(asset.site) !== input.scope.siteId)
        throw new MediaWorkflowError('Cross-site media operation is not allowed.', 403)
      await payload.update({
        collection: 'media-assets',
        id: operation.id,
        data: operation.undo,
        overrideAccess: true,
      } as never)
      restored.push(operation.id)
    } catch (error) {
      failures.push({
        id: operation.id,
        error: error instanceof Error ? error.message : 'Undo failed.',
      })
    }
  }
  return { restored, failures }
}

/** Candidates are checksum groups only; no request can merge them implicitly. */
export async function duplicateMediaCandidates(payload: Payload, siteId: string) {
  const result = await payload.find({
    collection: 'media-assets',
    where: { site: { equals: siteId } },
    depth: 0,
    limit: 1000,
    overrideAccess: true,
  } as never)
  const groups = new Map<string, Doc[]>()
  for (const asset of result.docs as unknown as Doc[]) {
    const checksum = String(asset.checksum ?? '')
    if (!checksum) continue
    groups.set(checksum, [...(groups.get(checksum) ?? []), asset])
  }
  return [...groups.entries()]
    .filter(([, assets]) => assets.length > 1)
    .map(([checksum, assets]) => ({
      checksum,
      assets: assets.map((asset) => ({
        id: id(asset.id),
        title: String(asset.title ?? ''),
        createdAt: asset.createdAt ?? null,
      })),
    }))
}

export async function reviewDuplicateMedia(
  payload: Payload,
  user: Doc | null | undefined,
  input: {
    scope: TeamScope
    checksum: string
    keepId: string
    discardIds: string[]
    action: 'keep' | 'merge'
    reason?: string
  },
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const candidateIds = [...new Set([input.keepId, ...input.discardIds])]
  if (candidateIds.length < 2)
    throw new MediaWorkflowError('Choose a keeper and at least one duplicate.')
  const assets = await Promise.all(
    candidateIds.map(
      async (assetId) =>
        (await payload.findByID({
          collection: 'media-assets',
          id: assetId,
          depth: 0,
          overrideAccess: true,
        } as never)) as unknown as Doc,
    ),
  )
  if (
    assets.some(
      (asset) =>
        id(asset.site) !== input.scope.siteId || String(asset.checksum ?? '') !== input.checksum,
    )
  )
    throw new MediaWorkflowError(
      'Duplicate review candidates must be same-site assets with the selected checksum.',
      409,
    )
  const audit = {
    action: `duplicate.${input.action}`,
    keepId: input.keepId,
    at: new Date().toISOString(),
    reason: cleanText(input.reason, 'Reason', 1000) || null,
  }
  for (const asset of assets) {
    if (id(asset.id) === input.keepId) continue
    if (input.action === 'merge') {
      const resolved = await resolveMediaReplacement(
        payload,
        assets.find((item) => id(item.id) === input.keepId)!,
      )
      if (!resolved || id(resolved.id) !== input.keepId)
        throw new MediaWorkflowError('Replacement loop detected; duplicate merge refused.', 409)
      await payload.update({
        collection: 'media-assets',
        id: asset.id,
        data: { replaceGloballyWith: input.keepId },
        overrideAccess: true,
      } as never)
      await payload.create({
        collection: 'media-asset-versions',
        data: {
          site: input.scope.siteId,
          asset: input.keepId,
          replacesAsset: asset.id,
          versionLabel: `duplicate-merge-${new Date().toISOString()}`,
          mode: 'all-usages',
          replacedUsageIds: [],
          impactCount: 0,
          reason: audit.reason,
        },
        overrideAccess: true,
      } as never)
    }
    await payload.update({
      collection: 'media-assets',
      id: asset.id,
      data: {
        customMetadata: { ...((asset.customMetadata as Doc) ?? {}), duplicateReview: audit },
      },
      overrideAccess: true,
    } as never)
  }
  return { action: input.action, keepId: input.keepId, reviewedIds: input.discardIds }
}

/**
 * Replacement is a bounded, site-scoped chain: old records remain audit evidence and all
 * readers resolve at most eight links. A cycle, missing target, or cross-site target is invalid.
 */
export async function resolveMediaReplacement(
  payload: Payload,
  media: Doc,
  publicDelivery = false,
): Promise<Doc | undefined> {
  const siteId = id(media.site)
  const seen = new Set<string>()
  let current = media
  for (let hops = 0; hops < replacementLimit; hops++) {
    const currentId = id(current.id)
    if (!currentId || seen.has(currentId)) return undefined
    if (publicDelivery && !publicMediaPolicyAllows(current)) return undefined
    seen.add(currentId)
    const nextId = id(current.replaceGloballyWith)
    if (!nextId) return current
    const next = (await payload
      .findByID({ collection: 'media-assets', id: nextId, depth: 0, overrideAccess: true } as never)
      .catch(() => undefined)) as unknown as Doc | undefined
    if (!next || id(next.site) !== siteId) return undefined
    current = next
  }
  return undefined
}

export async function updateMediaMetadata(
  payload: Payload,
  user: Doc | null | undefined,
  input: { scope: TeamScope; mediaId: string } & DamMetadata,
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const media = (await payload.findByID({
    collection: 'media-assets',
    id: input.mediaId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Doc
  if (id(media.site) !== input.scope.siteId)
    throw new MediaWorkflowError('Cross-site media update is not allowed.', 403)
  const data: Record<string, unknown> = {}
  if (input.title !== undefined) {
    const title = cleanText(input.title, 'Media title', 180)
    if (!title) throw new MediaWorkflowError('A media title is required.')
    data.title = title
  }
  if (input.altText !== undefined) data.altText = cleanText(input.altText, 'Alt text', 500) || null
  if (input.caption !== undefined) data.caption = cleanText(input.caption, 'Caption', 2_000) || null
  const textFields: Array<[keyof DamMetadata, number]> = [
    ['description', 5000],
    ['creatorCredit', 500],
    ['source', 1000],
    ['copyrightOwner', 500],
    ['license', 300],
    ['licenseType', 80],
    ['licenseUrl', 2000],
    ['usageRestrictions', 5000],
    ['consentReference', 500],
    ['modelReleaseReference', 500],
    ['propertyReleaseReference', 500],
  ]
  for (const [field, max] of textFields)
    if (input[field] !== undefined)
      data[field] = cleanText(String(input[field] ?? ''), String(field), max) || null
  for (const field of ['embargoUntil', 'rightsExpiresAt'] as const)
    if (input[field] !== undefined) data[field] = input[field]
  if (input.rightsStatus !== undefined) data.rightsStatus = input.rightsStatus
  if (input.governanceEnabled !== undefined) data.governanceEnabled = input.governanceEnabled
  if (input.customMetadata !== undefined) data.customMetadata = input.customMetadata
  if (input.retentionMode !== undefined) {
    const validModes = [
      'permanent',
      'scheduled-archive',
      'archive',
      'tombstone',
      'delete-candidate',
    ] as const
    if (!validModes.includes(input.retentionMode)) {
      throw new MediaWorkflowError('Invalid retention mode.', 400)
    }
    data.retentionMode = input.retentionMode
    if (input.retentionMode === 'tombstone') {
      data.removeFromDiscovery = true
      data.tombstoneLabel =
        cleanText(
          input.tombstoneLabel ?? String(media.tombstoneLabel ?? ''),
          'Tombstone label',
          500,
        ) || '[Media withdrawn]'
    }
  }
  if (input.tombstoneLabel !== undefined && data.tombstoneLabel === undefined) {
    data.tombstoneLabel = cleanText(input.tombstoneLabel ?? '', 'Tombstone label', 500) || null
  }
  if (input.removeFromDiscovery !== undefined && data.removeFromDiscovery === undefined) {
    data.removeFromDiscovery = Boolean(input.removeFromDiscovery)
  }
  if ((input as Record<string, unknown>).focalPoint !== undefined)
    data.focalPoint = (input as Record<string, unknown>).focalPoint
  if ((input as Record<string, unknown>).cropSettings !== undefined)
    data.cropSettings = (input as Record<string, unknown>).cropSettings
  return payload.update({
    collection: 'media-assets',
    id: input.mediaId,
    data,
    overrideAccess: true,
  } as never)
}

export async function tombstoneMedia(
  payload: Payload,
  user: Doc | null | undefined,
  input: { scope: TeamScope; mediaId: string; tombstoneLabel?: string; reason?: string },
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const media = (await payload.findByID({
    collection: 'media-assets',
    id: input.mediaId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Doc
  if (id(media.site) !== input.scope.siteId)
    throw new MediaWorkflowError('Cross-site media operation is not allowed.', 403)
  const label = cleanText(input.tombstoneLabel, 'Tombstone label', 500) || '[Media withdrawn]'
  const reason = cleanText(input.reason, 'Tombstone reason', 1000) || null
  return payload.update({
    collection: 'media-assets',
    id: input.mediaId,
    overrideAccess: true,
    data: {
      retentionMode: 'tombstone',
      removeFromDiscovery: true,
      tombstoneLabel: label,
      customMetadata: {
        ...((media.customMetadata as Doc) ?? {}),
        tombstoneAudit: {
          at: new Date().toISOString(),
          by: id(user?.id) || null,
          reason,
        },
      },
    },
  } as never)
}

export async function deleteOrphanedMedia(
  payload: Payload,
  config: AppConfig,
  user: Doc | null | undefined,
  input: { scope: TeamScope; mediaId: string },
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  const media = (await payload.findByID({
    collection: 'media-assets',
    id: input.mediaId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Doc
  if (id(media.site) !== input.scope.siteId)
    throw new MediaWorkflowError('Cross-site deletion is not allowed.', 403)
  if (media.retentionHold && media.retentionHold !== 'none')
    throw new MediaWorkflowError('Media under retention hold cannot be deleted.', 409)
  const [uses, heroReferences, replacementReferences, siteSettings] = await Promise.all([
    payload.find({
      collection: 'media-usages',
      where: { media: { equals: input.mediaId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    payload.find({
      collection: 'content',
      where: { heroMedia: { equals: input.mediaId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    payload
      .find({
        collection: 'media-assets',
        where: { replaceGloballyWith: { equals: input.mediaId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => ({ docs: [] })),
    typeof payload.findGlobal === 'function'
      ? (payload
          .findGlobal({
            slug: 'site-settings',
            depth: 0,
            overrideAccess: true,
          } as never)
          .catch(() => null) as unknown as Promise<Doc | null>)
      : Promise.resolve(null),
  ])
  const siteSettingsMedia = siteSettings
    ? [id(siteSettings.logo), id(siteSettings.defaultSocialImage), id(siteSettings.favicon)].filter(
        Boolean,
      )
    : []
  if (
    uses.docs.length ||
    heroReferences.docs.length ||
    replacementReferences.docs.length ||
    siteSettingsMedia.includes(input.mediaId)
  )
    throw new MediaWorkflowError(
      'Referenced media cannot be deleted. Replace it or detach every use first.',
      409,
    )
  // Cancellation is durable rather than relying on a best-effort process
  // signal. A worker rechecks both this state and the asset before decode.
  const queuedJobs = await payload
    .find({
      collection: 'media-jobs' as never,
      where: { status: { in: ['queued', 'running', 'retrying'] } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => ({ docs: [] }))
  for (const job of queuedJobs.docs as unknown as Doc[]) {
    const jobInput = job.input as { assetId?: string } | undefined
    if (jobInput?.assetId === input.mediaId)
      await payload
        .update({
          collection: 'media-jobs' as never,
          id: String(job.id),
          overrideAccess: true,
          data: {
            status: 'cancelled',
            failure: { message: 'Cancelled because the asset was deleted.' },
          },
        } as never)
        .catch(() => undefined)
  }
  const storage = mediaStorage(config)
  const blob = await resolveMediaBlob(payload, media)
  const storageKey = String(blob?.storageKey ?? media.storageLocation ?? '')
  if (!storageKey) throw new MediaWorkflowError('Media has no stored object.', 409)
  const siblingAssets = blob?.id
    ? await payload.find({
        collection: 'media-assets',
        where: { originalBlob: { equals: blob.id } },
        limit: 2,
        depth: 0,
        overrideAccess: true,
      } as never)
    : { docs: [media] }
  if (siblingAssets.docs.length > 1)
    throw new MediaWorkflowError(
      'This media shares a blob with another asset and cannot be deleted.',
      409,
    )
  const bytes = await storage.get(storageKey)
  await storage.remove(storageKey)
  try {
    await payload.delete({
      collection: 'media-assets',
      id: input.mediaId,
      overrideAccess: true,
    } as never)
    if (blob?.id)
      await payload.delete({
        collection: 'media-blobs',
        id: blob.id,
        overrideAccess: true,
      } as never)
    const variants = await payload
      .find({
        collection: 'media-variants',
        where: { asset: { equals: input.mediaId } },
        limit: 100,
        depth: 1,
        overrideAccess: true,
      } as never)
      .catch(() => ({ docs: [] }))
    for (const rawV of variants.docs as unknown as Doc[]) {
      const v = rawV
      const renditionBlobs = [v.blob, v.previousBlob] as unknown as Array<Doc | undefined>
      for (const vBlob of renditionBlobs) {
        if (vBlob?.storageKey) {
          await storage.remove(String(vBlob.storageKey)).catch(() => undefined)
        }
        if (vBlob?.id) {
          await payload
            .delete({
              collection: 'media-blobs',
              id: String(vBlob.id),
              overrideAccess: true,
            } as never)
            .catch(() => undefined)
        }
      }
      await payload
        .delete({
          collection: 'media-variants',
          id: String(v.id),
          overrideAccess: true,
        } as never)
        .catch(() => undefined)
    }
  } catch {
    if (bytes)
      await storage
        .put(storageKey, bytes, String(media.mimeType || 'application/octet-stream'))
        .catch(() => undefined)
    throw new MediaWorkflowError(
      'Media deletion could not be completed; bytes were restored for recovery.',
      500,
    )
  }
}

export const publicMediaPolicyAllows = (media: Doc) =>
  !media.removeFromDiscovery &&
  media.retentionMode !== 'tombstone' &&
  media.processingState !== 'quarantined' &&
  media.processingState !== 'failed' &&
  media.publicPolicy !== 'private' &&
  !mediaRightsIssue(media as DamMetadata)

export async function publicMedia(payload: Payload, mediaId: string): Promise<Doc | undefined> {
  return publicMediaWithAncestors(payload, mediaId, new Set())
}

async function publicMediaWithAncestors(
  payload: Payload,
  mediaId: string,
  visited: Set<string>,
): Promise<Doc | undefined> {
  if (visited.has(mediaId) || visited.size >= replacementLimit) return undefined
  visited.add(mediaId)
  const media = (await payload
    .findByID({ collection: 'media-assets', id: mediaId, depth: 0, overrideAccess: true } as never)
    .catch(() => undefined)) as unknown as Doc | undefined
  if (!media || !publicMediaPolicyAllows(media)) return undefined
  // Safe public policy: a rights expiry withdraws delivery rather than extending
  // a licence by accident. The governance dashboard exposes it for remediation.
  if (mediaRightsIssue(media as DamMetadata)) return undefined

  // Site settings logo, default social image, and favicon are public by site definition.
  const siteSettings =
    typeof payload.findGlobal === 'function'
      ? ((await payload
          .findGlobal({
            slug: 'site-settings',
            depth: 0,
            overrideAccess: true,
          } as never)
          .catch(() => null)) as unknown as Doc | null)
      : null
  if (
    siteSettings &&
    [id(siteSettings.logo), id(siteSettings.defaultSocialImage), id(siteSettings.favicon)].includes(
      mediaId,
    )
  ) {
    return resolveMediaReplacement(payload, media, true)
  }

  // Catalog media follows the live product lifecycle, never a stale usage projection.
  const products = await findIfRegistered(payload, {
    collection: 'products',
    where: {
      and: [
        { site: { equals: id(media.site) } },
        { media: { equals: mediaId } },
        { state: { equals: 'published' } },
        { removeFromDiscovery: { not_equals: true } },
        { retentionMode: { not_equals: 'tombstone' } },
      ],
    },
    depth: 0,
    limit: 1,
    overrideAccess: true,
  } as never)
  if (products.docs.length) return resolveMediaReplacement(payload, media, true)

  const references = await Promise.all([
    findIfRegistered(payload, {
      collection: 'content',
      where: {
        and: [
          { heroMedia: { equals: mediaId } },
          { status: { in: ['published', 'updated'] } },
          { site: { equals: id(media.site) } },
          { visibility: { equals: 'public' } },
          {
            or: [
              { publishedAt: { exists: false } },
              { publishedAt: { less_than_equal: new Date().toISOString() } },
            ],
          },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'media-usages',
      where: {
        and: [
          { media: { equals: mediaId } },
          { site: { equals: id(media.site) } },
          { approvedForPublic: { equals: true } },
        ],
      },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'podcast-episodes',
      where: {
        and: [
          {
            or: [{ audio: { equals: mediaId } }, { artwork: { equals: mediaId } }],
          },
          { status: { in: ['published', 'updated'] } },
          { site: { equals: id(media.site) } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'podcast-shows',
      where: {
        and: [
          { artwork: { equals: mediaId } },
          { status: { in: ['published', 'updated'] } },
          { site: { equals: id(media.site) } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'videos',
      where: {
        and: [
          {
            or: [
              { nativeMedia: { equals: mediaId } },
              { sourceAsset: { equals: mediaId } },
              { poster: { equals: mediaId } },
              { thumbnail: { equals: mediaId } },
            ],
          },
          { status: { in: ['published', 'updated'] } },
          { site: { equals: id(media.site) } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'brands',
      where: {
        and: [
          { site: { equals: id(media.site) } },
          { or: [{ logo: { equals: mediaId } }, { favicon: { equals: mediaId } }] },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'authors',
      where: { avatar: { equals: mediaId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
    findIfRegistered(payload, {
      collection: 'books',
      where: {
        and: [
          { site: { equals: id(media.site) } },
          { cover: { equals: mediaId } },
          { status: { in: ['published', 'updated'] } },
          { visibility: { equals: 'public' } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never),
  ])
  // The usage graph is a projection, not authority. Recheck live targets so a
  // private/unpublished article or removed attachment cannot keep bytes public
  // until the next reconciliation. Layouts use their immutable snapshot below.
  const liveUsages: Doc[] = []
  for (const usage of references[1]!.docs as Doc[]) {
    const relation = usage.usedBy as { relationTo?: string; value?: unknown } | undefined
    if (!relation) {
      liveUsages.push(usage)
      continue
    }
    if (String(relation.relationTo) === 'profiles') {
      // Governed profile images are a product-supported usage shape
      // (targetType 'profile', purpose 'avatar'/'cover'). Profiles carry
      // no site field — tenancy is the usage row's own site, already
      // matched to the media above — and their media-bearing fields are
      // avatar/cover rather than the content reference keys
      // referencedMedia scans for. The live recheck therefore mirrors the
      // content branch with profile semantics: the profile must still
      // exist, still be publicly renderable (visibility), and still
      // reference this media as its avatar or cover.
      const profile = (await payload
        .findByID({
          collection: 'profiles',
          id: id(relation.value),
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)) as Doc | null
      if (!profile || !canRenderPublic(profile as PublicState)) continue
      if ([profile.avatar, profile.cover].some((value) => id(value) === mediaId))
        liveUsages.push(usage)
      continue
    }
    if (!['content', 'social-network-variants'].includes(String(relation.relationTo))) continue
    const target = (await payload
      .findByID({
        collection: relation.relationTo,
        id: id(relation.value),
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)) as Doc | null
    if (!target || id(target.site) !== id(media.site) || !canRenderPublic(target as PublicState))
      continue
    if (
      relation.relationTo === 'content' &&
      ['article', 'page'].includes(String(target.contentType))
    ) {
      if (!['published', 'updated'].includes(String(target.status))) continue
      const family = (
        await findIfRegistered<Doc>(payload, {
          collection: 'article-family-content',
          where: { content: { equals: id(target.id) } },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
      ).docs[0]
      const revisionId = id(family?.latestPublishedRevision)
      if (!revisionId) continue
      const published = await payload
        .findByID({
          collection: 'revision-records',
          id: revisionId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      if (!published || id(published.article) !== id(family.id)) continue
      if (contentMediaReferences(target, published.document).some((ref) => ref.id === mediaId))
        liveUsages.push(usage)
      continue
    }
    if (referencedMedia(target).some((ref) => ref.id === mediaId)) liveUsages.push(usage)
  }
  references[1]!.docs = liveUsages as never
  for (const reference of references) {
    reference.docs = reference.docs.filter((record) => canRenderPublic(record as PublicState))
  }
  if (!references.some((reference) => reference.docs.length)) {
    // Responsive markup names the resolved version, while the published article
    // can retain its original media identity. Derive permission from a live,
    // same-site public ancestor, rechecking every policy in the chain.
    const ancestors = await findIfRegistered<Doc>(payload, {
      collection: 'media-assets',
      where: {
        and: [{ site: { equals: id(media.site) } }, { replaceGloballyWith: { equals: mediaId } }],
      },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    const resolvedTarget = await resolveMediaReplacement(payload, media, true)
    for (const ancestor of ancestors.docs) {
      if (id(ancestor.site) !== id(media.site)) continue
      const publicAncestor = await publicMediaWithAncestors(
        payload,
        id(ancestor.id),
        new Set(visited),
      )
      if (publicAncestor && resolvedTarget && id(publicAncestor.id) === id(resolvedTarget.id))
        return resolvedTarget
    }
    // A canvas publish commits its immutable snapshot immediately. Public bytes must not
    // depend on a later usage-graph reconciliation, or on mutable draft blocks.
    let page = 1
    for (;;) {
      const layouts = await findIfRegistered<Doc>(payload, {
        collection: 'page-layouts',
        where: {
          and: [
            { site: { equals: id(media.site) } },
            { status: { equals: 'published' } },
            { visibility: { equals: 'public' } },
          ],
        },
        limit: 100,
        page,
        sort: 'id',
        depth: 0,
        overrideAccess: true,
      })
      const approved = layouts.docs.some((layout) => {
        if (
          id(layout.site) !== id(media.site) ||
          !isPublicPageLayout(layout) ||
          !canRenderPublic(layout as PublicState)
        )
          return false
        const snapshot = layout.publishedPresentation as PublishedPresentation | null | undefined
        if (
          snapshot?.version !== 1 ||
          snapshot.visibility !== 'public' ||
          snapshot.document?.version !== 1 ||
          snapshot.document.siteId !== id(media.site)
        )
          return false
        const theme = resolveTheme(snapshot.document.theme?.id)
        if (
          theme.id !== snapshot.document.theme?.id ||
          theme.version !== snapshot.document.theme?.version
        )
          return false
        const blocks = snapshot.document.slots?.main
        if (!Array.isArray(blocks)) return false
        return blocks.some((block) => {
          if (!block || typeof block !== 'object') return false
          const definition = theme.componentRegistry[block.component]
          if (
            !definition ||
            definition.version !== block.componentVersion ||
            !theme.templateRegistry.layout.slots.main?.allowedComponents.includes(
              block.component,
            ) ||
            block.hidden ||
            (block.visible?.desktop === false &&
              block.visible?.tablet === false &&
              block.visible?.mobile === false)
          )
            return false
          return Object.entries(definition.fields).some(
            ([name, field]) => field.type === 'media' && id(block.props?.[name]) === mediaId,
          )
        })
      })
      if (approved) return resolveMediaReplacement(payload, media, true)
      if (layouts.docs.length < 100) return undefined
      page++
    }
  }
  return resolveMediaReplacement(payload, media, true)
}

/** Resolves MED-00 blobs while retaining read-only compatibility for pre-MED records. */
export async function resolveMediaBlob(payload: Payload, media: Doc): Promise<Doc | undefined> {
  const blobId = id(media.originalBlob)
  if (!blobId) return undefined
  const blob = (await payload
    .findByID({ collection: 'media-blobs', id: blobId, depth: 0, overrideAccess: true } as never)
    .catch(() => undefined)) as unknown as Doc | undefined
  if (!blob || blob.state !== 'ready' || id(blob.site) !== id(media.site)) return undefined
  return blob
}

export async function mediaStorageKey(payload: Payload, media: Doc): Promise<string | undefined> {
  const blob = await resolveMediaBlob(payload, media)
  return blob
    ? String(blob.storageKey)
    : typeof media.storageLocation === 'string' && !media.storageLocation.startsWith('local://')
      ? media.storageLocation
      : undefined
}

export { garbageCollectMediaVariants } from './variants'

export async function regenerateVariants(
  payload: Payload,
  user: Doc | null | undefined,
  input: {
    scope: TeamScope
    mediaId: string
    focalPoint?: { x: number; y: number }
    cropSettings?: { x: number; y: number; width: number; height: number }
    recipeKeys?: string[]
  },
) {
  await assertMediaPermission(payload, user, input.scope, 'content.edit')
  if (!payload.jobs?.queue)
    throw new MediaWorkflowError('The media worker queue is unavailable.', 503)
  if (input.focalPoint || input.cropSettings) {
    await payload.update({
      collection: 'media-assets',
      id: input.mediaId,
      overrideAccess: true,
      data: {
        ...(input.focalPoint ? { focalPoint: input.focalPoint } : {}),
        ...(input.cropSettings ? { cropSettings: input.cropSettings } : {}),
      },
    } as never)
  }
  return queueAssetVariantGeneration(payload, {
    assetId: input.mediaId,
    recipeKeys: input.recipeKeys,
    force: true,
  })
}

export async function listScopedMediaLibrary(
  payload: Payload,
  user: Doc | null | undefined,
  input: {
    siteId: string
    q?: string
    kind?: string
    mimeType?: string
    usage?: string
    retentionMode?: string
  },
) {
  await assertMediaPermission(payload, user, { kind: 'site', siteId: input.siteId }, 'content.read')

  // RC4-06 WS-2: database-backed search. The old implementation fetched
  // a single 200-asset page and filtered q/kind/mime IN MEMORY, so any
  // asset older than the newest 200 was silently invisible to search.
  // Now q/kind/mime/retention are pushed into Payload `where` clauses
  // and ALL matching pages are walked (200/page) up to a sane overall
  // bound of 5,000 assets. The `where` clauses are deliberate
  // over-approximations of the in-memory semantics (e.g. `like` is a
  // substring match; the mime prefix case is a substring that can only
  // occur at the start of a `type/subtype` value; q against the closed
  // `kind` select is expressed as equals on every kind containing q),
  // and the exact in-memory filter below still runs over the full
  // DB-filtered set, so observable semantics are unchanged.
  // The usage filter (referenced/orphan) depends on the usages join
  // (media-usages + content heroMedia), which cannot be expressed as a
  // media-assets `where`; it stays in memory — but now over the FULL
  // filtered set instead of one 200-asset page, with usages/versions/
  // content paginated the same way.
  const LIBRARY_MAX_ASSETS = 5000
  const LIBRARY_PAGE_SIZE = 200
  const query = (input.q ?? '').trim().toLowerCase()
  const kindFilter = (input.kind ?? '').trim().toLowerCase()
  const mimeFilter = (input.mimeType ?? '').trim().toLowerCase()
  const usageFilter = (input.usage ?? '').trim().toLowerCase()
  const retentionFilter = (input.retentionMode ?? '').trim().toLowerCase()

  const assetConditions: Record<string, unknown>[] = [{ site: { equals: input.siteId } }]
  if (query) {
    const kindMatches = ['image', 'audio', 'video', 'document', 'cover', 'thumbnail', 'graphic']
      .filter((kind) => kind.includes(query))
      .map((kind) => ({ kind: { equals: kind } }))
    assetConditions.push({
      or: [
        { title: { like: query } },
        { originalFilename: { like: query } },
        { caption: { like: query } },
        { altText: { like: query } },
        { mimeType: { like: query } },
        ...kindMatches,
      ],
    })
  }
  if (kindFilter && kindFilter !== 'all') assetConditions.push({ kind: { equals: kindFilter } })
  if (mimeFilter && mimeFilter !== 'all') assetConditions.push({ mimeType: { like: mimeFilter } })
  if (!retentionFilter) {
    assetConditions.push({ removeFromDiscovery: { not_equals: true } })
  } else if (retentionFilter === 'active') {
    assetConditions.push(
      { retentionMode: { not_equals: 'tombstone' } },
      { retentionMode: { not_equals: 'archive' } },
      { removeFromDiscovery: { not_equals: true } },
    )
  } else if (retentionFilter !== 'all') {
    assetConditions.push({ retentionMode: { equals: retentionFilter } })
  }
  const assetWhere = assetConditions.length === 1 ? assetConditions[0] : { and: assetConditions }

  const findAllPages = async (
    run: (page: number, limit: number) => Promise<{ docs: Doc[]; hasNextPage?: boolean }>,
    maxDocs: number,
  ) => {
    const docs: Doc[] = []
    for (let page = 1; docs.length < maxDocs; page++) {
      const result = await run(page, LIBRARY_PAGE_SIZE)
      docs.push(...result.docs)
      const hasNext = result.hasNextPage ?? result.docs.length === LIBRARY_PAGE_SIZE
      if (!hasNext) break
    }
    return { docs: docs.slice(0, maxDocs) }
  }

  const [assetsResult, usagesResult, versionsResult, contentResult] = await Promise.all([
    findAllPages(
      async (page, limit) =>
        payload.find({
          collection: 'media-assets',
          where: assetWhere,
          depth: 0,
          limit,
          page,
          sort: '-updatedAt',
          overrideAccess: true,
        } as never) as unknown as Promise<{ docs: Doc[]; hasNextPage?: boolean }>,
      LIBRARY_MAX_ASSETS,
    ),
    findAllPages(
      (page, limit) =>
        findIfRegistered<Doc>(payload, {
          collection: 'media-usages',
          where: { site: { equals: input.siteId } },
          depth: 0,
          limit,
          page,
          overrideAccess: true,
        } as never),
      LIBRARY_MAX_ASSETS,
    ),
    findAllPages(
      (page, limit) =>
        findIfRegistered<Doc>(payload, {
          collection: 'media-asset-versions',
          where: { site: { equals: input.siteId } },
          depth: 0,
          limit,
          page,
          sort: '-createdAt',
          overrideAccess: true,
        } as never),
      LIBRARY_MAX_ASSETS,
    ),
    findAllPages(
      (page, limit) =>
        findIfRegistered<Doc>(payload, {
          collection: 'content',
          where: { site: { equals: input.siteId } },
          depth: 0,
          limit,
          page,
          overrideAccess: true,
        } as never),
      LIBRARY_MAX_ASSETS,
    ),
  ])

  const usagesByAsset = new Map<
    string,
    Array<{
      id: string
      targetType: string
      targetId: string
      field: string
      purpose: string
      lifecycle: string
    }>
  >()
  for (const rawUsage of usagesResult.docs) {
    const mediaId = id(rawUsage.media)
    if (!mediaId) continue
    const list = usagesByAsset.get(mediaId) ?? []
    list.push({
      id: id(rawUsage.id),
      targetType: String(rawUsage.targetType ?? 'content'),
      targetId: String(rawUsage.targetId ?? id((rawUsage.usedBy as Doc | undefined)?.value)),
      field: String(rawUsage.field ?? 'heroMedia'),
      purpose: String(rawUsage.purpose ?? 'hero'),
      lifecycle: String(rawUsage.lifecycle ?? 'draft'),
    })
    usagesByAsset.set(mediaId, list)
  }

  for (const rawContent of contentResult.docs) {
    const heroId = id(rawContent.heroMedia)
    const contentId = id(rawContent.id)
    if (!heroId || !contentId) continue
    const list = usagesByAsset.get(heroId) ?? []
    if (!list.some((item) => item.targetId === contentId && item.field === 'heroMedia')) {
      list.push({
        id: `content:${contentId}:hero`,
        targetType: 'content',
        targetId: contentId,
        field: 'heroMedia',
        purpose: 'hero',
        lifecycle: lifecycleFor(rawContent.status),
      })
      usagesByAsset.set(heroId, list)
    }
  }

  const versionsByAsset = new Map<
    string,
    Array<{
      id: string
      assetId: string
      replacesAssetId: string
      versionLabel: string
      mode: string
      reason: string | null
      impactCount: number
      createdAt: string | null
    }>
  >()
  for (const rawVersion of versionsResult.docs) {
    const assetId = id(rawVersion.asset)
    const replacesAssetId = id(rawVersion.replacesAsset)
    const entry = {
      id: id(rawVersion.id),
      assetId,
      replacesAssetId,
      versionLabel: String(rawVersion.versionLabel ?? ''),
      mode: String(rawVersion.mode ?? 'new-asset'),
      reason: rawVersion.reason ? String(rawVersion.reason) : null,
      impactCount: Number(rawVersion.impactCount ?? 0),
      createdAt: rawVersion.createdAt ? String(rawVersion.createdAt) : null,
    }
    if (assetId) {
      versionsByAsset.set(assetId, [...(versionsByAsset.get(assetId) ?? []), entry])
    }
    if (replacesAssetId && replacesAssetId !== assetId) {
      versionsByAsset.set(replacesAssetId, [...(versionsByAsset.get(replacesAssetId) ?? []), entry])
    }
  }

  const items = (assetsResult.docs as unknown as Doc[]).map((asset) => {
    const assetId = id(asset.id)
    const usages = usagesByAsset.get(assetId) ?? []
    const versions = versionsByAsset.get(assetId) ?? []
    const replaceGloballyWith = id(asset.replaceGloballyWith) || null
    const retentionMode = String(asset.retentionMode ?? 'permanent')
    return {
      id: assetId,
      title: String(asset.title ?? ''),
      originalFilename: typeof asset.originalFilename === 'string' ? asset.originalFilename : '',
      kind: String(asset.kind ?? 'document'),
      altText: typeof asset.altText === 'string' ? asset.altText : '',
      caption: typeof asset.caption === 'string' ? asset.caption : '',
      mimeType: String(asset.mimeType ?? ''),
      sizeBytes: Number(asset.sizeBytes ?? 0),
      width: typeof asset.width === 'number' ? asset.width : null,
      height: typeof asset.height === 'number' ? asset.height : null,
      durationSeconds: typeof asset.durationSeconds === 'number' ? asset.durationSeconds : null,
      processingState: String(asset.processingState ?? ''),
      retentionMode,
      tombstoneLabel: typeof asset.tombstoneLabel === 'string' ? asset.tombstoneLabel : null,
      removeFromDiscovery: Boolean(asset.removeFromDiscovery),
      replaceGloballyWith,
      usageCount: usages.length,
      referenced: usages.length > 0,
      usages,
      versionCount: versions.length,
      versions,
      url: `/media/${assetId}`,
    }
  })

  return items.filter((item) => {
    if (query) {
      const haystack = [
        item.title,
        item.originalFilename,
        item.caption,
        item.altText,
        item.mimeType,
        item.kind,
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(query)) return false
    }
    if (kindFilter && kindFilter !== 'all' && item.kind.toLowerCase() !== kindFilter) {
      return false
    }
    if (mimeFilter && mimeFilter !== 'all') {
      const m = item.mimeType.toLowerCase()
      if (mimeFilter.endsWith('/') ? !m.startsWith(mimeFilter) : m !== mimeFilter) {
        return false
      }
    }
    if ((usageFilter === 'referenced' || usageFilter === 'used') && !item.referenced) return false
    if ((usageFilter === 'orphan' || usageFilter === 'unused') && item.referenced) return false
    if (!retentionFilter) {
      if (item.removeFromDiscovery) return false
    } else if (retentionFilter !== 'all') {
      if (retentionFilter === 'active') {
        if (
          item.retentionMode === 'tombstone' ||
          item.retentionMode === 'archive' ||
          item.removeFromDiscovery
        )
          return false
      } else if (item.retentionMode.toLowerCase() !== retentionFilter) {
        return false
      }
    }
    return true
  })
}

export async function getScopedMediaAssetDetail(
  payload: Payload,
  user: Doc | null | undefined,
  input: { siteId: string; mediaId: string },
) {
  await assertMediaPermission(payload, user, { kind: 'site', siteId: input.siteId }, 'content.read')
  const asset = (await payload
    .findByID({
      collection: 'media-assets',
      id: input.mediaId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)) as unknown as Doc | null
  if (!asset) throw new MediaWorkflowError('Media asset not found.', 404)
  if (id(asset.site) !== input.siteId)
    throw new MediaWorkflowError('Cross-site media access is not allowed.', 403)
  const library = await listScopedMediaLibrary(payload, user, { siteId: input.siteId })
  const detail = library.find((item) => item.id === id(asset.id))
  const resolved = await resolveMediaReplacement(payload, asset, false)
  return {
    ...(detail ?? {
      id: id(asset.id),
      title: String(asset.title ?? ''),
      originalFilename: typeof asset.originalFilename === 'string' ? asset.originalFilename : '',
      kind: String(asset.kind ?? 'document'),
      altText: typeof asset.altText === 'string' ? asset.altText : '',
      caption: typeof asset.caption === 'string' ? asset.caption : '',
      mimeType: String(asset.mimeType ?? ''),
      sizeBytes: Number(asset.sizeBytes ?? 0),
      width: typeof asset.width === 'number' ? asset.width : null,
      height: typeof asset.height === 'number' ? asset.height : null,
      durationSeconds: typeof asset.durationSeconds === 'number' ? asset.durationSeconds : null,
      processingState: String(asset.processingState ?? ''),
      retentionMode: String(asset.retentionMode ?? 'permanent'),
      tombstoneLabel: typeof asset.tombstoneLabel === 'string' ? asset.tombstoneLabel : null,
      removeFromDiscovery: Boolean(asset.removeFromDiscovery),
      replaceGloballyWith: id(asset.replaceGloballyWith) || null,
      usageCount: 0,
      referenced: false,
      usages: [],
      versionCount: 0,
      versions: [],
      url: `/media/${id(asset.id)}`,
    }),
    effectiveAssetId: resolved ? id(resolved.id) : null,
    publiclyDeliverable: Boolean(await publicMedia(payload, id(asset.id))),
  }
}
