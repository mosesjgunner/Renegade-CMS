import { isDeepStrictEqual } from 'node:util'
import { safeFetch } from '../core/external-boundary'
import {
  stockAcquisition,
  validateCachedStockCandidate,
  type StockCandidate,
} from './stock-media-contract'
import { inspectMedia } from './storage'
import { validStockMediaTransport, type StockMediaTransport } from './stock-media-transport'

const MAX_STOCK_BYTES = 25 * 1024 * 1024
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
const VIDEO_TYPES = ['video/mp4'] as const
export class StockDownloadError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 409 | 413 | 415 | 502 | 503,
  ) {
    super(message)
  }
}

type Resolved = {
  candidate: StockCandidate
  siteId: string
  connectionId: string
  revision: string
}
const tooLarge = () => new StockDownloadError('Stock media exceeds the permitted import size.', 413)
const wrongType = () =>
  new StockDownloadError('Stock media has an unsupported or mismatched file type.', 415)

/** Only a selected, normalized result is downloadable. No arbitrary URL or
 * provider credential is accepted here. Native safeFetch keeps its own socket
 * DNS guard; fixture transports remain injectable for local proof. */
export async function fetchStockMediaBytes(
  candidate: StockCandidate,
  maxUploadBytes: number,
  transport: StockMediaTransport,
) {
  if (!validStockMediaTransport(transport))
    throw new StockDownloadError('Stock-media transport is unavailable.', 503)
  const reviewed = validateCachedStockCandidate(candidate.provider, candidate.kind, candidate)
  if (!reviewed) throw new StockDownloadError('Stock-media selection needs review.', 409)
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes <= 0) throw tooLarge()
  const maxBytes = Math.min(maxUploadBytes, MAX_STOCK_BYTES)
  const allowedContentTypes: readonly string[] =
    reviewed.kind === 'image' ? IMAGE_TYPES : VIDEO_TYPES
  let response: Response
  try {
    response = await safeFetch(
      reviewed.directUrl,
      {
        headers: { Accept: allowedContentTypes.join(', ') },
      },
      {
        allowedOrigins: new URL(reviewed.directUrl).origin,
        maxRedirects: 0,
        timeoutMs: 15_000,
        maxBytes,
        allowedContentTypes,
        fetcher: transport.fetcher,
        resolve: transport.resolve,
      },
    )
  } catch (error) {
    if (error instanceof Error && error.message.includes('size limit')) throw tooLarge()
    if (error instanceof Error && error.message.includes('unsupported content type'))
      throw wrongType()
    throw new StockDownloadError('Stock-media download unavailable.', 502)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new StockDownloadError('Stock-media download unavailable.', 502)
  }
  const reader = response.body?.getReader()
  if (!reader) throw wrongType()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw tooLarge()
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof StockDownloadError) throw error
    throw new StockDownloadError('Stock-media download interrupted.', 502)
  } finally {
    reader.releaseLock()
  }
  if (!length) throw wrongType()
  const bytes = Buffer.concat(chunks, length)
  let media
  try {
    media = inspectMedia(bytes)
  } catch {
    throw wrongType()
  }
  const declared = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (
    media.kind !== reviewed.kind ||
    !allowedContentTypes.includes(media.mimeType) ||
    declared !== media.mimeType
  )
    throw wrongType()
  return { bytes, mimeType: media.mimeType, extension: media.extension, checksum: media.sha256 }
}

/** Internal preparation only, never an HTTP response. Re-resolve the signed
 * selection after download, including actor/permissions/current credential
 * and all reviewed metadata. No asset write or receipt publication here.
 * The eventual DAM persist must perform its own final authority/fencing check. */
export async function prepareStockAcquisition(
  resolveSelection: () => Promise<Resolved>,
  maxUploadBytes: number,
  transport: StockMediaTransport,
) {
  const before = await resolveSelection()
  const file = await fetchStockMediaBytes(before.candidate, maxUploadBytes, transport)
  const after = await resolveSelection()
  if (
    before.siteId !== after.siteId ||
    before.connectionId !== after.connectionId ||
    before.revision !== after.revision ||
    !isDeepStrictEqual(before.candidate, after.candidate)
  )
    throw new StockDownloadError('Stock-media selection changed. Search again.', 409)
  const receipt = stockAcquisition(
    after.candidate,
    { siteId: after.siteId, connectionId: after.connectionId },
    new Date().toISOString(),
  )
  return { file, receipt, candidate: after.candidate }
}
