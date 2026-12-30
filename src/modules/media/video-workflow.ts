import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import type { AppConfig } from '../core/config'
import { mediaStorage } from './storage'
import { configuredVideoProcessor, localVideoRecipe } from './video'
import { probeAudioEngine } from './ffmpeg'
import { deliveryFingerprint, streamcopyEnabledFromEnv } from './video-delivery'
import { queueJobGuarded } from '../operations/job-admission'

const id = (value: unknown) => String((value as { id?: string } | null)?.id ?? value ?? '')

export async function processVideoAsset(
  payload: Payload,
  config: AppConfig,
  videoAssetId: string,
  options?: { force?: boolean; streamcopy?: boolean },
) {
  const record = (await payload.findByID({
    collection: 'video-assets' as never,
    id: videoAssetId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown>
  if (record.cancelRequested) return { completed: false, cancelled: true }
  const source = (await payload.findByID({
    collection: 'media-assets',
    id: id(record.sourceAsset),
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown>
  if (source.kind !== 'video' || source.mimeType !== 'video/mp4')
    throw new Error('Only verified MP4 source assets are supported by the local video recipe.')
  const blob = (await payload.findByID({
    collection: 'media-blobs',
    id: id(source.originalBlob),
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown>
  const storage = mediaStorage(config)
  const bytes = await storage.get(String(blob.storageKey))
  if (!bytes) throw new Error('Private video source bytes are unavailable.')
  const processor = configuredVideoProcessor()
  // PERF-11 F-B10 (video half): work-level dedupe, mirroring PERF-10's
  // variant dedupe. A re-run (task retry, stale-claim re-queue, duplicate
  // delivery) previously re-ran the full transcode unconditionally. The
  // prior run's outputs may stand in for a fresh transcode only when
  // every input provably matches: same recipe key + version, same
  // processor provider, the stored probe checksum equal to the current
  // source bytes' checksum, and every persisted output object still
  // present in storage (a missing object regenerates — self-heal).
  // An explicit force (operator regeneration) always reprocesses.
  // CARP-03: when the prior run stored a delivery receipt, reuse
  // additionally requires the CARP-01 fingerprint to match (source
  // digest + recipe + delivery profile + engine version, tenant-scoped
  // to the source's site) and every stored artifact verification to
  // have passed — an unverified or stale-profile delivery never stands
  // in for fresh work.
  if (!options?.force) {
    const priorOutputs = Array.isArray(record.outputs) ? record.outputs : []
    const priorMetadata = (record.metadata ?? {}) as Record<string, unknown>
    const sourceChecksum = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    let deliveryMatches = true
    const priorDelivery = priorMetadata.delivery as
      | { fingerprint?: unknown; artifacts?: unknown; verificationStatus?: unknown }
      | undefined
    if (priorDelivery) {
      const engine = await probeAudioEngine().catch(() => null)
      const currentFingerprint = deliveryFingerprint({
        siteId: id(source.site),
        sourceChecksum,
        recipeKey: localVideoRecipe.key,
        recipeVersion: localVideoRecipe.version,
        ffmpegVersion: engine?.ffmpeg.version ?? null,
        ffprobeVersion: engine?.ffprobe.version ?? null,
      })
      const artifacts = Array.isArray(priorDelivery.artifacts)
        ? (priorDelivery.artifacts as Array<Record<string, unknown>>)
        : []
      // Legacy-mode receipts carry no artifact list (verification
      // not-applicable); streamcopy receipts must show every artifact
      // verified. A receipt claiming verification with a missing or
      // failed artifact never matches.
      deliveryMatches =
        priorDelivery.fingerprint === currentFingerprint &&
        (priorDelivery.verificationStatus === 'not-applicable' ||
          (artifacts.length > 0 && artifacts.every((artifact) => artifact.status === 'verified')))
    }
    if (
      deliveryMatches &&
      priorOutputs.length > 0 &&
      record.recipeKey === localVideoRecipe.key &&
      Number(record.recipeVersion) === localVideoRecipe.version &&
      priorMetadata.processor === processor.provider &&
      priorMetadata.checksum === sourceChecksum
    ) {
      let allPresent = true
      for (const output of priorOutputs) {
        const storageKey = String((output as Record<string, unknown>).storageKey ?? '')
        if (!storageKey || !(await storage.exists(storageKey))) {
          allPresent = false
          break
        }
      }
      if (allPresent) {
        await payload.update({
          collection: 'video-assets' as never,
          id: videoAssetId,
          overrideAccess: true,
          data: {
            processingState: 'ready',
            progress: 100,
            heartbeatAt: new Date().toISOString(),
            failure: null,
          } as never,
        } as never)
        return { completed: true, count: priorOutputs.length, deduplicated: true }
      }
    }
  }
  const attempts = Number(record.attempts || 0) + 1
  await payload.update({
    collection: 'video-assets' as never,
    id: videoAssetId,
    overrideAccess: true,
    data: {
      processingState: 'probing',
      progress: 2,
      attempts,
      heartbeatAt: new Date().toISOString(),
      failure: null,
    } as never,
  } as never)
  try {
    const result = await processor.process({
      source: bytes,
      recipe: localVideoRecipe,
      // CARP-03: streamcopy delivery is opt-in (env CARP_VIDEO_STREAMCOPY)
      // until the rollout is ratified; an explicit caller option wins.
      delivery: { streamcopy: options?.streamcopy ?? streamcopyEnabledFromEnv() },
      onProgress: async (progress) => {
        const latest = (await payload.findByID({
          collection: 'video-assets' as never,
          id: videoAssetId,
          depth: 0,
          overrideAccess: true,
        } as never)) as unknown as Record<string, unknown>
        if (latest.cancelRequested) throw new Error('Video processing cancelled by operator.')
        await payload.update({
          collection: 'video-assets' as never,
          id: videoAssetId,
          overrideAccess: true,
          data: {
            processingState: 'processing',
            progress,
            heartbeatAt: new Date().toISOString(),
          } as never,
        } as never)
      },
    })
    const siteId = id(source.site)
    // CARP-03: stamp the tenant-scoped delivery fingerprint onto the
    // receipt before it is persisted on the record. The record flip to
    // `ready` below is the atomic publication point: outputs are
    // written under versioned keys first and become visible only when
    // this update lands with the verified receipt attached.
    const delivery = result.delivery
      ? {
          ...result.delivery,
          fingerprint: deliveryFingerprint({
            siteId,
            sourceChecksum: result.metadata.checksum,
            recipeKey: localVideoRecipe.key,
            recipeVersion: localVideoRecipe.version,
            ffmpegVersion: result.delivery.engine.ffmpeg,
            ffprobeVersion: result.delivery.engine.ffprobe,
          }),
        }
      : null
    const persisted: Array<Record<string, unknown>> = []
    let hlsIndex = 0
    for (const output of result.outputs) {
      const extension =
        output.mimeType === 'video/mp4'
          ? 'mp4'
          : output.mimeType === 'application/vnd.apple.mpegurl'
            ? 'm3u8'
            : output.mimeType === 'video/mp2t'
              ? 'ts'
              : 'jpg'
      const filename =
        output.key === 'hls' && extension === 'ts'
          ? `segment-${String(hlsIndex++).padStart(3, '0')}.ts`
          : `${output.key}.${extension}`
      const storageKey = `${siteId}/video/${videoAssetId}/r${localVideoRecipe.version}/${filename}`
      await storage.put(storageKey, output.bytes, output.mimeType)
      persisted.push({
        key: output.key,
        filename,
        storageKey,
        mimeType: output.mimeType,
        checksum: output.checksum,
        sizeBytes: output.bytes.byteLength,
        width: output.width,
        height: output.height,
      })
    }
    const previous = Array.isArray(record.outputs) ? record.outputs : []
    await payload.update({
      collection: 'video-assets' as never,
      id: videoAssetId,
      overrideAccess: true,
      data: {
        processingState: 'ready',
        recipeKey: localVideoRecipe.key,
        recipeVersion: localVideoRecipe.version,
        progress: 100,
        metadata: { ...result.metadata, processor: processor.provider, delivery },
        outputs: persisted,
        lastGoodOutputs: previous.length ? previous : persisted,
        heartbeatAt: new Date().toISOString(),
        failure: null,
      } as never,
    } as never)
    await payload.update({
      collection: 'media-assets',
      id: String(source.id),
      overrideAccess: true,
      data: {
        durationSeconds: result.metadata.durationSeconds,
        width: result.metadata.width,
        height: result.metadata.height,
        videoMetadata: result.metadata,
        processingState: 'ready',
      } as never,
    } as never)
    // PERF-12 / F-B12: the job record carries the transcode's measured
    // subprocess resource use (peak RSS / CPU), so the media-heavy
    // envelope has per-job evidence instead of folklore. CARP-03 adds
    // the delivery summary (plan + encode calls) in the same spirit.
    return {
      completed: true,
      count: persisted.length,
      subprocess: result.subprocess ?? null,
      delivery: delivery
        ? {
            mode: delivery.mode,
            fingerprint: delivery.fingerprint,
            streamEncodeCalls: delivery.streamEncodeCalls,
            verificationStatus: delivery.verificationStatus,
          }
        : null,
    }
  } catch (error) {
    await payload
      .update({
        collection: 'video-assets' as never,
        id: videoAssetId,
        overrideAccess: true,
        data: {
          processingState: String(error).includes('cancelled') ? 'cancelled' : 'failed',
          failure: {
            message:
              error instanceof Error ? error.message.slice(0, 1000) : 'Video processing failed.',
            retryable: attempts < 4,
          },
          heartbeatAt: new Date().toISOString(),
        } as never,
      } as never)
      .catch(() => undefined)
    throw error
  }
}

export async function queueVideoProcessing(payload: Payload, videoAssetId: string, force = false) {
  const asset = (await payload.findByID({
    collection: 'video-assets' as never,
    id: videoAssetId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown>
  const key = `video:${videoAssetId}:${id(asset.sourceAsset)}:${localVideoRecipe.key}:v${localVideoRecipe.version}`
  if (!payload.jobs?.queue) throw new Error('The media-heavy queue is unavailable.')
  const queued = await queueJobGuarded(payload, {
    task: 'video-process',
    queue: 'media-heavy',
    input: {
      videoAssetId,
      idempotencyKey: force ? `${key}:regen:${Date.now()}` : key,
      // PERF-11: carry force across the queue boundary (as PERF-10 did
      // for variants) so the handler can bypass the work-level dedupe
      // for an explicit operator regeneration.
      force,
    },
  } as never)
  await payload.update({
    collection: 'video-assets' as never,
    id: videoAssetId,
    overrideAccess: true,
    data: { processingState: 'queued', progress: 0, cancelRequested: false } as never,
  } as never)
  return queued
}

/**
 * HARD-07 F7-1: the asset sweep alone is not enough. `video-process`
 * carries the constant concurrency key `media.video-process:global`, so
 * a payload-jobs row stranded at `processing=true` excludes EVERY later
 * video-process job from Payload's claim query forever — re-queueing a
 * replacement without resetting the stranded row queues work that can
 * never run. The stranded rows therefore get the standard stale-claim
 * reconciler update first (reset with one attempt consumed and
 * exponential `waitUntil`, or `hasError` /
 * `StaleClaimRecoveryExhausted` once `totalTried` reaches the task's
 * declared 4 attempts); only assets whose claim was reset — not
 * exhausted — are re-queued. An exhausted claim whose asset cannot be
 * identified poisons the global key, so no replacement is queued at
 * all that sweep.
 */
const VIDEO_PROCESS_MAX_ATTEMPTS = 4 // mirrors the video-process task retries config

export async function recoverStaleVideoJobs(payload: Payload, staleMs = 15 * 60_000) {
  const stale = await payload.find({
    collection: 'video-assets' as never,
    where: {
      and: [
        { processingState: { in: ['probing', 'processing'] } },
        { heartbeatAt: { less_than: new Date(Date.now() - staleMs).toISOString() } },
      ],
    },
    limit: 20,
    depth: 0,
    overrideAccess: true,
  } as never)

  const exhaustedAssetIds = new Set<string>()
  let exhaustedUnknownClaim = false
  if (payload.collections?.['payload-jobs']) {
    const now = Date.now()
    const stranded = await payload
      .find({
        collection: 'payload-jobs',
        where: {
          and: [
            { taskSlug: { equals: 'video-process' } },
            { processing: { equals: true } },
            { updatedAt: { less_than_equal: new Date(now - staleMs).toISOString() } },
            { completedAt: { exists: false } },
          ],
        },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    for (const rawJob of stranded?.docs ?? []) {
      const job = rawJob as unknown as Record<string, unknown>
      const totalTried = Number(job.totalTried ?? 0)
      const input = (job.input ?? {}) as Record<string, unknown>
      const assetId = typeof input.videoAssetId === 'string' ? input.videoAssetId : ''
      // Payload stores job errors as a JSON object ({ name, message, ... });
      // a plain string fails the field's validation and the update is lost.
      const updated = await payload
        .update({
          collection: 'payload-jobs',
          id: job.id as never,
          data:
            totalTried >= VIDEO_PROCESS_MAX_ATTEMPTS
              ? {
                  processing: false,
                  hasError: true,
                  error: {
                    name: 'StaleClaimRecoveryExhausted',
                    message:
                      'Video process job abandoned: the worker died mid-run and the stale-claim recovery budget is exhausted.',
                  },
                }
              : {
                  processing: false,
                  totalTried: totalTried + 1,
                  waitUntil: new Date(now + 1_000 * 2 ** totalTried).toISOString(),
                },
          overrideAccess: true,
        } as never)
        .then(() => true)
        .catch(() => false)
      if (updated && totalTried >= VIDEO_PROCESS_MAX_ATTEMPTS) {
        if (assetId) exhaustedAssetIds.add(assetId)
        else exhaustedUnknownClaim = true
      }
    }
  }

  for (const item of stale.docs) {
    if (exhaustedUnknownClaim || exhaustedAssetIds.has(String(item.id))) continue
    // Recovery is a redelivery, not an operator-requested regeneration.
    // If the original job finishes first, reuse its verified outputs.
    await queueVideoProcessing(payload, String(item.id))
  }
  return stale.docs.length
}
