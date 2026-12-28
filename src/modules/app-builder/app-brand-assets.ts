import type { Payload } from 'payload'
import { createHash } from 'node:crypto'
import { loadConfig } from '../core/config'
import { mediaStorage } from '../media/storage'
import { mediaRightsIssue } from '../media/workflow'
import { AppSettingsError } from './settings'
import type { AppSpec } from './contracts'
const id = (v: unknown) =>
  typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? String(v.id) : ''
const changed = () =>
  new AppSettingsError(
    'app:conflict',
    409,
    'Brand image rights or bytes changed. Review and save again.',
  )
/** Exact governed original; no public URL or asset substitution. Owner ACL,
 * tenant, rights, retention and bounds are checked before any storage read. */
export async function loadGovernedAppBrandBytes(
  payload: Payload,
  siteId: string,
  user: unknown,
  expected: { mediaId: string; sha256: string },
) {
  const asset = await payload
    .findByID({
      collection: 'media-assets',
      id: expected.mediaId,
      depth: 0,
      overrideAccess: false,
      user: user as never,
    })
    .catch(() => null)
  if (
    !asset ||
    id(asset.site) !== siteId ||
    !['image', 'cover', 'thumbnail', 'graphic'].includes(asset.kind) ||
    asset.rightsStatus !== 'approved' ||
    asset.originalExportAllowed !== true ||
    mediaRightsIssue({
      rightsStatus: asset.rightsStatus ?? undefined,
      rightsExpiresAt: asset.rightsExpiresAt,
      embargoUntil: asset.embargoUntil,
    }) ||
    ['tombstone', 'archive'].includes(asset.retentionMode ?? '') ||
    asset.tombstoneLabel ||
    !id(asset.originalBlob)
  )
    throw changed()
  const original = await payload
    .findByID({
      collection: 'media-blobs',
      id: id(asset.originalBlob),
      depth: 0,
      overrideAccess: false,
      user: user as never,
    })
    .catch(() => null)
  const size = Number(original?.sizeBytes)
  if (
    !original ||
    id(original.site) !== siteId ||
    original.state !== 'ready' ||
    original.checksum !== asset.checksum ||
    original.checksum !== 'sha256:' + expected.sha256 ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(original.mimeType) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 16 * 1024 * 1024
  )
    throw changed()
  const stream = await mediaStorage(loadConfig()).open(original.storageKey, 0, size)
  if (!stream) throw changed()
  const reader = stream.getReader(),
    chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > size) throw changed()
      chunks.push(Buffer.from(next.value))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const bytes = Buffer.concat(chunks, total)
  if (total !== size || createHash('sha256').update(bytes).digest('hex') !== expected.sha256)
    throw changed()
  return bytes
}
export async function loadGovernedAppImages(payload: Payload, spec: AppSpec, actorId: string) {
  const user = await payload
    .findByID({
      collection: 'users',
      id: actorId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (!user || user.role !== 'owner') throw changed()
  const icon = await loadGovernedAppBrandBytes(payload, spec.siteId, user, spec.icon)
  const splash =
    spec.splash.mediaId === spec.icon.mediaId && spec.splash.sha256 === spec.icon.sha256
      ? icon
      : await loadGovernedAppBrandBytes(payload, spec.siteId, user, spec.splash)
  return { icon, splash }
}
