import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { MediaWorkflowError, uploadMedia } from '@/modules/media/workflow'
import { readBoundedUploadBody } from '@/modules/media/upload-staging'
import { loadConfig } from '@/modules/core/config'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const appConfig = loadConfig()
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  try {
    // HARD-05 / F-7: read the body through the bounded streaming
    // reader (the same one the studio upload paths use) instead of
    // buffering via formData()/arrayBuffer() after only a declared
    // Content-Length pre-check. The reader rejects oversized declared
    // lengths up front and aborts a chunked or lying-length body the
    // moment it grows past the cap — 413 without ever holding the
    // whole oversized body in memory. The cap keeps the route's
    // historical +1 MB multipart-overhead slack; the workflow still
    // enforces maxUploadBytes on the file itself.
    const body = await readBoundedUploadBody(request, appConfig.storage.maxUploadBytes + 1_000_000)
    const form = await new Response(body, {
      headers: { 'content-type': request.headers.get('content-type') ?? '' },
    }).formData()
    const file = form.get('file')
    if (!(file instanceof File)) throw new MediaWorkflowError('A media file is required.')
    const siteId = String(form.get('siteId') ?? '')
    if (!siteId) throw new MediaWorkflowError('A site is required.')
    const asset = await uploadMedia(payload, appConfig, {
      user: auth.user as never,
      scope: {
        kind: String(form.get('scopeKind') ?? 'site') as 'site' | 'publication' | 'space',
        siteId,
        publicationId: String(form.get('publicationId') ?? '') || null,
        spaceId: String(form.get('spaceId') ?? '') || null,
      },
      title: String(form.get('title') ?? file.name),
      altText: String(form.get('altText') ?? '') || undefined,
      caption: String(form.get('caption') ?? '') || undefined,
      originalFilename: file.name,
      focalPoint:
        form.get('focalX') !== null && form.get('focalY') !== null
          ? { x: Number(form.get('focalX')), y: Number(form.get('focalY')) }
          : undefined,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })
    return NextResponse.json({ asset, url: `/media/${asset.id}` }, { status: 201 })
  } catch (error) {
    const status =
      error instanceof MediaWorkflowError
        ? error.status
        : typeof (error as { status?: unknown })?.status === 'number'
          ? Number((error as { status: number }).status)
          : 400
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Upload failed.' },
      { status },
    )
  }
}
