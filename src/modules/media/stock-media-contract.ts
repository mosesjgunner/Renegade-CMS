import { isDeepStrictEqual } from 'node:util'

export const STOCK_ACQUISITION_KEY = 'stockAcquisitionV1'
export const STOCK_POLICY_VERSION = '2026-12-24.v1'
const STOCK_WRITE_PERMIT = Symbol('stock-acquisition-server-write')

export type StockProvider = 'pexels' | 'pixabay'
type StockKind = 'image' | 'video'
type JsonRecord = Record<string, unknown>

export type StockCandidate = Readonly<{
  provider: StockProvider
  providerId: string
  kind: StockKind
  title: string
  creator: string
  sourcePageUrl: string
  directUrl: string
  thumbnailUrl: string
}>

const record = (value: unknown): JsonRecord | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined

const boundedText = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined

const providerId = (value: unknown) => {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id) ? id : undefined
}

const sourceHosts: Record<StockProvider, readonly string[]> = {
  pexels: ['www.pexels.com', 'pexels.com'],
  pixabay: ['pixabay.com', 'www.pixabay.com'],
}
const mediaHosts: Record<StockProvider, readonly string[]> = {
  pexels: ['images.pexels.com', 'videos.pexels.com'],
  pixabay: ['cdn.pixabay.com'],
}

function allowedUrl(value: unknown, hosts: readonly string[]): string | undefined {
  if (typeof value !== 'string' || value.length > 2000) return undefined
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !hosts.includes(url.hostname)
    )
      return undefined
    return url.href
  } catch {
    return undefined
  }
}

/** Normalize a single documented result. Unknown variants/hosts stay unavailable.
 * These pure adapters do not fetch, grant permissions or create DAM assets.
 */
export function normalizeStockCandidate(
  provider: StockProvider,
  kind: StockKind,
  value: unknown,
): StockCandidate | null {
  if ((provider !== 'pexels' && provider !== 'pixabay') || (kind !== 'image' && kind !== 'video'))
    return null
  const raw = record(value)
  if (!raw) return null
  const id = providerId(raw.id)
  const source = allowedUrl(provider === 'pexels' ? raw.url : raw.pageURL, sourceHosts[provider])
  const creator = boundedText(
    provider === 'pexels'
      ? kind === 'image'
        ? raw.photographer
        : record(raw.user)?.name
      : raw.user,
    500,
  )
  let direct: string | undefined
  let thumbnail: string | undefined
  if (provider === 'pexels') {
    if (kind === 'image') {
      const src = record(raw.src)
      direct = allowedUrl(src?.large ?? src?.original, ['images.pexels.com'])
      thumbnail = allowedUrl(src?.medium ?? src?.small, ['images.pexels.com'])
    } else {
      const files = Array.isArray(raw.video_files) ? raw.video_files.slice(0, 20) : []
      for (const file of files) {
        const variant = record(file)
        if (variant?.file_type !== 'video/mp4') continue
        const candidate = allowedUrl(variant.link, ['videos.pexels.com'])
        if (candidate) {
          direct = candidate
          break
        }
      }
      thumbnail = allowedUrl(raw.image, ['images.pexels.com'])
    }
  } else if (kind === 'image') {
    direct = allowedUrl(raw.largeImageURL ?? raw.webformatURL, mediaHosts.pixabay)
    thumbnail = allowedUrl(raw.previewURL, mediaHosts.pixabay)
  } else {
    const videos = record(raw.videos)
    for (const size of ['small', 'medium', 'tiny', 'large']) {
      const variant = record(videos?.[size])
      const url = allowedUrl(variant?.url, mediaHosts.pixabay)
      if (
        url &&
        typeof variant?.size === 'number' &&
        Number.isSafeInteger(variant.size) &&
        variant.size > 0 &&
        variant.size <= 25 * 1024 * 1024
      ) {
        direct = url
        thumbnail = allowedUrl(variant.thumbnail, mediaHosts.pixabay)
        if (thumbnail) break
      }
    }
  }
  if (!id || !source || !creator || !direct || !thumbnail) return null
  const title =
    boundedText(provider === 'pexels' ? raw.alt : raw.tags, 180) ?? `Stock ${kind} ${id}`
  return {
    provider,
    providerId: id,
    kind,
    title,
    creator,
    sourcePageUrl: source,
    directUrl: direct,
    thumbnailUrl: thumbnail,
  }
}

export type StockAcquisition = Readonly<{
  version: 1
  policyVersion: typeof STOCK_POLICY_VERSION
  provider: StockProvider
  providerId: string
  kind: StockKind
  sourcePageUrl: string
  creator: string
  siteId: string
  connectionId: string
  acquiredAt: string
  retention: 'selected-local-use'
  redistribution: 'not-authorized'
}>

const exactIso = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value

/** A receipt describes acquisition, not an unrestricted CC or owned license. */
export function stockAcquisition(
  candidate: StockCandidate,
  scope: { siteId: string; connectionId: string },
  acquiredAt: string,
): StockAcquisition {
  const receipt: StockAcquisition = {
    version: 1,
    policyVersion: STOCK_POLICY_VERSION,
    provider: candidate.provider,
    providerId: candidate.providerId,
    kind: candidate.kind,
    sourcePageUrl: candidate.sourcePageUrl,
    creator: candidate.creator,
    siteId: scope.siteId,
    connectionId: scope.connectionId,
    acquiredAt,
    retention: 'selected-local-use',
    redistribution: 'not-authorized',
  }
  if (!validStockAcquisition(receipt)) throw new Error('Invalid stock-media acquisition receipt.')
  return receipt
}

export function validStockAcquisition(value: unknown): value is StockAcquisition {
  const raw = record(value)
  if (!raw || (raw.provider !== 'pexels' && raw.provider !== 'pixabay')) return false
  return (
    Object.keys(raw).length === 12 &&
    raw.version === 1 &&
    raw.policyVersion === STOCK_POLICY_VERSION &&
    typeof raw.providerId === 'string' &&
    Boolean(providerId(raw.providerId)) &&
    (raw.kind === 'image' || raw.kind === 'video') &&
    Boolean(allowedUrl(raw.sourcePageUrl, sourceHosts[raw.provider])) &&
    Boolean(boundedText(raw.creator, 500)) &&
    Boolean(boundedText(raw.siteId, 128)) &&
    Boolean(boundedText(raw.connectionId, 128)) &&
    exactIso(raw.acquiredAt) &&
    raw.retention === 'selected-local-use' &&
    raw.redistribution === 'not-authorized'
  )
}

function acquisitionField(doc: JsonRecord | undefined) {
  const metadata = record(doc?.customMetadata)
  return {
    present: Boolean(metadata && Object.hasOwn(metadata, STOCK_ACQUISITION_KEY)),
    value: metadata?.[STOCK_ACQUISITION_KEY],
  }
}

/** Only the future canonical ingestion service can pass this process-local permit.
 * A JSON REST body cannot construct it. This is not itself a connection check.
 */
export function stockAcquisitionContext(receipt: StockAcquisition): JsonRecord {
  if (!validStockAcquisition(receipt)) throw new Error('Invalid stock-media acquisition receipt.')
  return { stockAcquisitionPermit: STOCK_WRITE_PERMIT, stockAcquisitionReceipt: receipt }
}

const siteIdOf = (value: unknown) => String(record(value)?.id ?? value ?? '')

/** Reserve the acquisition marker on the existing DAM asset; ordinary metadata
 * writes cannot introduce, replace or remove it.
 */
export function stockAcquisitionWriteIssue(input: {
  operation: 'create' | 'update'
  data?: JsonRecord
  originalDoc?: JsonRecord
  context?: JsonRecord
}): string | undefined {
  const before = acquisitionField(input.originalDoc)
  const after = acquisitionField(input.data)
  if (before.present) {
    if (!validStockAcquisition(before.value)) return 'Stock-media acquisition needs review.'
    if (
      input.data &&
      Object.hasOwn(input.data, 'customMetadata') &&
      (!after.present || !isDeepStrictEqual(after.value, before.value))
    )
      return 'Stock-media acquisition rights cannot be changed or removed.'
    if (
      input.data &&
      Object.hasOwn(input.data, 'site') &&
      siteIdOf(input.data.site) !== before.value.siteId
    )
      return 'Stock-media acquisition belongs to another site.'
    if (input.data && Object.hasOwn(input.data, 'kind') && input.data.kind !== before.value.kind)
      return 'Stock-media acquisition kind cannot change.'
    if (
      input.data &&
      Object.hasOwn(input.data, 'originalExportAllowed') &&
      input.data.originalExportAllowed !== false
    )
      return 'Stock-media original export is not authorized.'
    return undefined
  }
  if (!after.present) return undefined
  if (
    input.operation !== 'create' ||
    input.context?.stockAcquisitionPermit !== STOCK_WRITE_PERMIT ||
    !validStockAcquisition(after.value) ||
    !isDeepStrictEqual(input.context.stockAcquisitionReceipt, after.value) ||
    siteIdOf(input.data?.site) !== after.value.siteId ||
    input.data?.kind !== after.value.kind ||
    input.data?.originalExportAllowed !== false ||
    input.data?.publicPolicy !== 'private' ||
    input.data?.rightsStatus !== 'pending'
  )
    return 'Stock-media acquisition must be created by the authorized import service.'
  return undefined
}

/** Explicitly reject a transferable archive before reading any original bytes.
 * Operational same-install recovery is separate; no archive is silently broken.
 */
export function stockTransferIssue(asset: JsonRecord): string | undefined {
  const acquisition = acquisitionField(asset)
  if (!acquisition.present) return undefined
  if (!validStockAcquisition(acquisition.value)) return 'Stock-media acquisition needs review.'
  return 'Stock-media original is not authorized for transferable export.'
}

/** Validate a stored normalized candidate without inventing provider metadata.
 * The durable cache is never an authority for broader rights. */
export function validateCachedStockCandidate(
  provider: StockProvider,
  kind: StockKind,
  value: unknown,
): StockCandidate | null {
  const raw = record(value)
  if (!raw || raw.provider !== provider || raw.kind !== kind) return null
  const id = providerId(raw.providerId)
  const title = boundedText(raw.title, 180)
  const creator = boundedText(raw.creator, 500)
  const sourcePageUrl = allowedUrl(raw.sourcePageUrl, sourceHosts[provider])
  const directUrl = allowedUrl(
    raw.directUrl,
    provider === 'pexels'
      ? [kind === 'image' ? 'images.pexels.com' : 'videos.pexels.com']
      : mediaHosts.pixabay,
  )
  const thumbnailUrl = allowedUrl(
    raw.thumbnailUrl,
    provider === 'pexels' ? ['images.pexels.com'] : mediaHosts.pixabay,
  )
  if (!id || !title || !creator || !sourcePageUrl || !directUrl || !thumbnailUrl) return null
  return { provider, providerId: id, kind, title, creator, sourcePageUrl, directUrl, thumbnailUrl }
}
