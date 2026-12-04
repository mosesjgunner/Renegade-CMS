import config from '@payload-config'
import { getPayload, type Payload } from 'payload'
import { NextResponse } from 'next/server'

import { loadConfig } from '@/modules/core/config'
import {
  importOpenMedia,
  OpenMediaError,
  searchOpenMedia,
  type OpenMediaProvider,
  type OpenMediaResult,
} from '@/modules/media/open-media'
import {
  assertMediaPermission,
  getScopedMediaAssetDetail,
  MediaWorkflowError,
} from '@/modules/media/workflow'
import { isRegisteredCollection } from '@/modules/public/registered-collections'

export const runtime = 'nodejs'

type Doc = Record<string, unknown>

/**
 * Open library (WS-7): search + import for Openverse / Wikimedia Commons.
 * Fails closed with a 404 when the media-studio module is disabled (its
 * collections are not registered — mirrored from the graphics routes),
 * requires an authenticated staff user, and asserts media permissions in
 * the service layer, exactly like the other /api/media routes. All
 * provider traffic is server-side; the browser never talks to the
 * libraries directly.
 */
async function openLibraryContext(
  request: Request,
): Promise<{ payload: Payload; user: Doc } | { response: NextResponse }> {
  const payload = await getPayload({ config })
  if (
    !isRegisteredCollection(payload, 'media-assets') ||
    !isRegisteredCollection(payload, 'media-jobs')
  )
    return {
      response: NextResponse.json(
        { error: 'Media Studio is not enabled on this install.' },
        { status: 404 },
      ),
    }
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user)
    return {
      response: NextResponse.json({ error: 'Authentication is required.' }, { status: 401 }),
    }
  return { payload, user: auth.user as unknown as Doc }
}

function errorResponse(error: unknown) {
  const status =
    error instanceof OpenMediaError || error instanceof MediaWorkflowError ? error.status : 400
  return NextResponse.json(
    { error: error instanceof Error ? error.message : 'Open library request failed.' },
    { status },
  )
}

const parseProvider = (value: string | null): OpenMediaProvider => {
  if (value === 'wikimedia') return 'wikimedia'
  return 'openverse'
}

export async function GET(request: Request) {
  const gate = await openLibraryContext(request)
  if ('response' in gate) return gate.response
  try {
    const params = new URL(request.url).searchParams
    const siteId = params.get('siteId') ?? ''
    if (!siteId) throw new OpenMediaError('A site is required.')
    // Searching the library is a read against the caller's media scope.
    await assertMediaPermission(gate.payload, gate.user, { kind: 'site', siteId }, 'content.read')
    const provider = parseProvider(params.get('provider'))
    const type = params.get('type') === 'all' ? 'all' : 'image'
    const page = Number(params.get('page') ?? 1) || 1
    const result = await searchOpenMedia({
      provider,
      query: params.get('q') ?? '',
      mediaType: type as 'image' | 'all',
      page,
    })
    return NextResponse.json(result)
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  const gate = await openLibraryContext(request)
  if ('response' in gate) return gate.response
  try {
    const body = (await request.json().catch(() => null)) as {
      siteId?: string
      publicationId?: string | null
      spaceId?: string | null
      scopeKind?: 'site' | 'publication' | 'space'
      copyrightOwner?: string
      result?: OpenMediaResult
    } | null
    if (!body?.result) throw new OpenMediaError('A search result to import is required.')
    const siteId = String(body.siteId ?? '')
    if (!siteId) throw new OpenMediaError('A site is required.')
    const scope = {
      kind: body.scopeKind ?? 'site',
      siteId,
      publicationId: body.publicationId ?? null,
      spaceId: body.spaceId ?? null,
    } as const
    // uploadMedia asserts content.edit again inside the funnel; asserting
    // here first keeps a denied import from downloading any bytes.
    await assertMediaPermission(gate.payload, gate.user, scope, 'content.edit')
    const asset = await importOpenMedia(gate.payload, loadConfig(), {
      result: body.result,
      user: gate.user,
      scope,
      copyrightOwner: body.copyrightOwner,
    })
    const assetId = String((asset as { id?: unknown }).id ?? '')
    const media = await getScopedMediaAssetDetail(gate.payload, gate.user, {
      siteId,
      mediaId: assetId,
    }).catch(() => null)
    return NextResponse.json({ asset, media, assetId }, { status: 201 })
  } catch (error) {
    return errorResponse(error)
  }
}
