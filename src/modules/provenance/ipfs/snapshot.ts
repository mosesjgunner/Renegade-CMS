import sharp from 'sharp'
import type { Payload } from 'payload'
import { withPublicArticle } from '../public-release'
import { isRecordId, recordId } from '../http'
import { type SessionDb } from '../database'
import { rawCid, maxPublicBlock } from './raw'
import { loadConfig } from '../../core/config'
import { mediaStorage } from '../../media/storage'
import { publicMediaPolicyAllows, resolveMediaBlob } from '../../media/workflow'
import { canonical, sha256 } from '../signing'

export interface ReleaseBlock {
  readonly cid: string
  readonly bytes: Uint8Array
  readonly fingerprint: string
  readonly mediaId: string
  readonly revisionId: string
}
const minted = new WeakSet<ReleaseBlock>()
export const isReleaseBlock = (block: ReleaseBlock) => minted.has(block)

export function eligibleRaster(media: Record<string, unknown>, site: string, now = new Date()) {
  return (
    recordId(media.site) === site &&
    media.publicPolicy === 'published-use' &&
    media.rightsStatus === 'approved' &&
    ['owned', 'public-domain'].includes(String(media.licenseType)) &&
    media.processingState === 'ready' &&
    media.storageProvider === 'local' &&
    !media.usageRestrictions &&
    !media.replaceGloballyWith &&
    media.originalExportAllowed === true &&
    !media.embargoUntil &&
    !media.rightsExpiresAt &&
    [undefined, null, 'permanent'].includes(media.retentionMode as string | null | undefined) &&
    publicMediaPolicyAllows(media) &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(String(media.mimeType))
  )
}

export async function withPublicRaster<T>(
  payload: Payload,
  contentId: string,
  site: string,
  execute: (block: ReleaseBlock, db: SessionDb) => Promise<T>,
) {
  return withPublicArticle(
    payload,
    contentId,
    site,
    async ({ store, content, revisionId, lockMedia, db }) => {
      const mediaId = recordId(content.heroMedia)
      if (!isRecordId(mediaId) || !(await lockMedia(mediaId))) return null
      const media = (await store.findByID({
        collection: 'media-assets',
        id: mediaId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Record<string, unknown>
      const sourceSize = Number(media.sizeBytes)
      if (
        !eligibleRaster(media, site) ||
        !Number.isSafeInteger(sourceSize) ||
        sourceSize < 1 ||
        sourceSize > 5 * 1024 * 1024
      )
        return null
      const blob = await resolveMediaBlob(store, media)
      if (
        !blob ||
        blob.storageProvider !== 'local' ||
        Number(blob.sizeBytes) !== sourceSize ||
        typeof blob.storageKey !== 'string' ||
        typeof blob.checksum !== 'string' ||
        !/^sha256:[a-f0-9]{64}$/.test(blob.checksum)
      )
        return null
      const storage = mediaStorage(loadConfig())
      if (storage.provider !== 'local') return null
      const stream = await storage.open(blob.storageKey, 0, sourceSize - 1)
      if (!stream) return null
      const reader = stream.getReader()
      const chunks: Uint8Array[] = []
      let count = 0
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          count += value.byteLength
          if (count > sourceSize) {
            await reader.cancel()
            return null
          }
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }
      const input = Buffer.concat(chunks)
      if (count !== sourceSize || 'sha256:' + sha256(input) !== blob.checksum) return null
      const raster = sharp(input, {
        limitInputPixels: 12_000_000,
        animated: false,
        failOn: 'error',
      })
      const meta = await raster.metadata()
      if (!['png', 'jpeg', 'webp'].includes(meta.format ?? '') || (meta.pages ?? 1) > 1) return null
      // Re-encode a small still image. Sharp drops original metadata unless explicitly retained.
      const bytes = await raster
        .rotate()
        .resize(768, 768, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer()
      if (bytes.length > maxPublicBlock) return null
      const cid = rawCid(bytes)
      const block = {
        bytes,
        cid,
        fingerprint: sha256(canonical({ site, contentId, revisionId, mediaId, cid })),
        revisionId,
        mediaId,
      }
      minted.add(block)
      try {
        return await execute(block, db)
      } finally {
        minted.delete(block)
      }
    },
  )
}
