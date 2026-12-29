import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { mediaStorage } from '@/modules/media/storage'
import { parseByteRange, streamOriginalMedia } from '@/modules/media/range-serving'
import { mediaStorageKey, publicMedia } from '@/modules/media/workflow'
import { verifyPrivateMediaLink } from '@/modules/media/private-links'
import { loadConfig } from '@/modules/core/config'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'
import { formatMimeTypes, standardRecipes, type VariantFormat } from '@/modules/media/variants'

import { fetchPortfolioMedia } from '@/modules/creator-studio/portfolio-public'

export const runtime = 'nodejs'

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const appConfig = loadConfig()
  const payload = await getPayload({ config })
  const { id } = await params
  const url = new URL(request.url)
  const variantKey =
    url.searchParams.get('variant') ||
    (standardRecipes[url.searchParams.get('v') || ''] ? url.searchParams.get('v') : null)
  const formatParam = url.searchParams.get('format') || url.searchParams.get('fmt')
  const recipeVersion = url.searchParams.has('variant') ? url.searchParams.get('v') : null
  const isDownload = url.searchParams.get('download') === 'true'

  const portfolio = url.searchParams.get('portfolio')
  let media: Record<string, unknown> | undefined = portfolio === null
    ? await publicMedia(payload, id)
    : isDownload ? undefined : (await fetchPortfolioMedia(payload, request.headers, portfolio, id, url.searchParams.get('preview') === '1')) as unknown as Record<string, unknown> | undefined
  const isPublic = portfolio === null && Boolean(media)
  const auth = portfolio !== null ? { user: null } : await payload.auth({ headers: request.headers }).catch(() => ({ user: null }))
  const isStaff = Boolean(
    auth.user && ['owner', 'administrator', 'staff'].includes(String(auth.user.role)),
  )

  if (!media && isStaff && portfolio === null) {
    media = (await payload
      .findByID({ collection: 'media-assets', id, depth: 0, overrideAccess: true } as never)
      .catch(() => undefined)) as unknown as Record<string, unknown> | undefined
    const siteId =
      typeof media?.site === 'object' && media.site !== null
        ? String((media.site as { id?: unknown }).id ?? '')
        : String(media?.site ?? '')
    const dam = (media?.dam ?? {}) as Record<string, unknown>
    const isTombstonedOrQuarantined =
      media?.retentionMode === 'tombstone' ||
      dam.retentionMode === 'tombstone' ||
      Boolean(media?.removeFromDiscovery) ||
      Boolean(dam.removeFromDiscovery) ||
      media?.processingState === 'quarantined'
    if (isTombstonedOrQuarantined || !(await checkOperatorSiteAccess(payload, auth.user, siteId))) {
      media = undefined
    }
  }

  // RC4-06 WS-2: signed private-delivery link (`?ml=`). A valid token
  // substitutes only for the published-backing / staff-session
  // requirement — verifyPrivateMediaLink re-checks live state and
  // rights. An invalid/expired token falls through to the normal
  // decision path (which denies) without revealing which check failed.
  // Behaviour is unchanged when `ml` is absent.
  const mlToken = portfolio === null ? url.searchParams.get('ml') : null
  if (!media && mlToken) {
    if (await verifyPrivateMediaLink(payload, mlToken, id)) {
      media = (await payload
        .findByID({ collection: 'media-assets', id, depth: 0, overrideAccess: true } as never)
        .catch(() => undefined)) as unknown as Record<string, unknown> | undefined
    }
  }

  if (!media)
    return new NextResponse('Not found', {
      status: 404,
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' },
    })

  // Editorial URLs are mutable: rights, private policy and replacement can change.
  // Revalidate public bytes on every use; authenticated delivery must never be cached.
  const cacheHeaders = {
    'Cache-Control': isPublic ? 'public, max-age=0, must-revalidate' : 'private, no-store',
    Vary: 'Cookie, Authorization',
  }

  const storage = mediaStorage(appConfig)

  // 1. Variant resolution and serving
  if (variantKey) {
    // Prevent DoS: only registered approved recipes can be requested
    if (!standardRecipes[variantKey]) {
      return new NextResponse('Invalid variant requested', { status: 400 })
    }
    if (recipeVersion && Number(recipeVersion) !== standardRecipes[variantKey].version) {
      return new NextResponse('Variant recipe version is no longer active', { status: 404 })
    }

    const variantDocs = (
      await payload.find({
        collection: 'media-variants',
        where: {
          and: [
            { asset: { equals: String(media.id) } },
            { recipeKey: { equals: variantKey } },
            { processingState: { equals: 'ready' } },
          ],
        },
        limit: 10,
        depth: 1,
        overrideAccess: true,
      } as never)
    ).docs as unknown as Record<string, unknown>[]

    // Pick variant: requested format first, then modern formats (AVIF -> WebP -> JPEG)
    let chosenVariant: Record<string, unknown> | undefined
    if (formatParam) {
      chosenVariant = variantDocs.find((v) => v.format === formatParam)
      if (!chosenVariant)
        return new NextResponse('Requested format is unavailable', {
          status: 503,
          headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' },
        })
    }
    if (!chosenVariant) {
      chosenVariant =
        variantDocs.find((v) => v.format === 'avif') ||
        variantDocs.find((v) => v.format === 'webp') ||
        variantDocs.find((v) => v.format === 'jpeg') ||
        variantDocs[0]
    }

    if (chosenVariant) {
      const blob = chosenVariant.blob as Record<string, unknown> | string | undefined
      let blobKey = typeof blob === 'object' && blob !== null ? String(blob.storageKey || '') : ''
      let checksum = typeof blob === 'object' && blob !== null ? String(blob.checksum || '') : ''
      let mimeType = typeof blob === 'object' && blob !== null ? String(blob.mimeType || '') : ''

      if (!blobKey) {
        const blobId =
          typeof blob === 'string'
            ? blob
            : typeof blob === 'object' && blob !== null
              ? String((blob as { id?: string }).id || '')
              : ''
        if (blobId) {
          const blobDoc = (await payload
            .findByID({
              collection: 'media-blobs',
              id: blobId,
              depth: 0,
              overrideAccess: true,
            } as never)
            .catch(() => null)) as Record<string, unknown> | null
          if (blobDoc) {
            blobKey = String(blobDoc.storageKey || '')
            checksum = String(blobDoc.checksum || '')
            mimeType = String(blobDoc.mimeType || '')
          }
        }
      }

      mimeType = mimeType || formatMimeTypes[chosenVariant.format as VariantFormat] || 'image/webp'

      if (blobKey) {
        const bytes = await storage.get(blobKey)
        if (bytes) {
          const ifNoneMatch = request.headers.get('if-none-match')
          if (ifNoneMatch && ifNoneMatch === checksum) {
            return new NextResponse(null, {
              status: 304,
              headers: { ...cacheHeaders, ETag: checksum },
            })
          }

          const headers: Record<string, string> = {
            'Content-Type': mimeType,
            'Content-Length': String(bytes.byteLength),
            ...cacheHeaders,
            ETag: checksum,
            'Content-Location': `/media/${id}?variant=${encodeURIComponent(variantKey)}&format=${chosenVariant.format}&v=${chosenVariant.recipeVersion || standardRecipes[variantKey].version}`,
            'X-Content-Type-Options': 'nosniff',
          }

          if (isDownload) {
            const baseName = String(media.originalFilename || media.title || id).replace(
              /\.[^/.]+$/,
              '',
            )
            headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(
              `${baseName}-${variantKey}.${chosenVariant.format}`,
            )}"`
          }

          // Asynchronously update last accessed timestamp for LRU / GC tracking
          void payload
            .update({
              collection: 'media-variants',
              id: String(chosenVariant.id),
              overrideAccess: true,
              data: { lastAccessedAt: new Date().toISOString() },
            } as never)
            .catch(() => undefined)

          return new NextResponse(Buffer.from(bytes), { headers })
        }
      }
    }

    // Requests are never allowed to invoke Sharp.  The upload/manual-retry
    // queue owns work and public clients receive an explicit retry signal.
    return new NextResponse('Variant is processing or unavailable', {
      status: 503,
      headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' },
    })
  }

  // 2. Deliver original bytes (default / fallback)
  const key = await mediaStorageKey(payload, media)
  if (!key) return new NextResponse('Not found', { status: 404 })
  // Public and authorized private audio/video range requests are common for
  // browser/native seeking. Do not pull the entire object from disk or S3
  // for every small decoder request; HEAD likewise needs metadata only.
  const rangeHeader = request.headers.get('range')
  if (request.method === 'HEAD' || rangeHeader?.startsWith('bytes=')) {
    const mimeType = String(media.mimeType || 'application/octet-stream')
    const streamHeaders: Record<string, string> = { ...cacheHeaders }
    if (request.method === 'HEAD' && !rangeHeader?.startsWith('bytes=')) {
      if (mimeType.includes('svg'))
        streamHeaders['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'"
      if (isDownload) {
        const ext = mimeType.split('/')[1] || 'bin'
        const filename = String(media.originalFilename || `${id}.${ext}`)
        streamHeaders['Content-Disposition'] = `attachment; filename="${encodeURIComponent(filename)}"`
      }
    }
    const response = await streamOriginalMedia({
      storage,
      key,
      mimeType,
      checksum: String(media.checksum || ''),
      rangeHeader,
      ifNoneMatch: request.headers.get('if-none-match'),
      head: request.method === 'HEAD',
      headers: streamHeaders,
    })
    return response ?? new NextResponse('Not found', {
      status: 404,
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' },
    })
  }
  const bytes = await storage.get(key)
  if (!bytes) return new NextResponse('Not found', { status: 404 })

  const checksum = String(media.checksum || '')
  const ifNoneMatch = request.headers.get('if-none-match')
  if (ifNoneMatch && ifNoneMatch === checksum) {
    return new NextResponse(null, { status: 304, headers: { ...cacheHeaders, ETag: checksum } })
  }

  const mimeType = String(media.mimeType || 'application/octet-stream')
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
    'Content-Length': String(bytes.byteLength),
    ...cacheHeaders,
    ETag: checksum,
    'X-Content-Type-Options': 'nosniff',
  }
  const range = parseByteRange(request.headers.get('range'), bytes.byteLength)
  if (range === null)
    return new NextResponse(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${bytes.byteLength}`, 'Accept-Ranges': 'bytes' },
    })
  if (range) {
    const body = bytes.slice(range.from, range.to + 1)
    return new NextResponse(Buffer.from(body), {
      status: 206,
      headers: {
        ...headers,
        'Content-Length': String(body.byteLength),
        'Content-Range': `bytes ${range.from}-${range.to}/${bytes.byteLength}`,
        'Accept-Ranges': 'bytes',
      },
    })
  }
  headers['Accept-Ranges'] = 'bytes'
  if (mimeType.includes('svg')) {
    headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'"
  }
  if (isDownload) {
    const ext = mimeType.split('/')[1] || 'bin'
    const filename = String(media.originalFilename || `${id}.${ext}`)
    headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(filename)}"`
  }

  return new NextResponse(Buffer.from(bytes), { headers })
}

export async function HEAD(request: Request, context: { params: Promise<{ id: string }> }) {
  const response = await GET(request, context)
  // A caller passing an ordinary GET Request to this function must not leave
  // a newly opened range stream or file descriptor pending.
  await response.body?.cancel().catch(() => undefined)
  return new NextResponse(null, { status: response.status, headers: response.headers })
}
