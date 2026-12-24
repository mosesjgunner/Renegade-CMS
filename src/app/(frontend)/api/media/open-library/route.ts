import config from '@payload-config'
import { getPayload, type Payload } from 'payload'
import { NextResponse } from 'next/server'

import { loadConfig } from '@/modules/core/config'
import { readBoundedJson } from '@/modules/core/external-boundary'
import {
  issueOpenMediaSelection,
  resolveOpenMediaSelection,
} from '@/modules/media/open-media-selection'
import {
  importOpenMedia,
  OpenMediaError,
  openMediaImportDecision,
  searchOpenMedia,
  type OpenMediaProvider,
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
  // Keep the historical default only for an omitted provider. Unknown or disabled
  // sources must never trigger a search against another provider.
  if (value === null || value === 'openverse') return 'openverse'
  if (value === 'wikimedia') return 'wikimedia'
  throw new OpenMediaError('Unknown open-media provider.')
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
    const query = (params.get('q') ?? '').trim()
    const page = Number(params.get('page') ?? 1) || 1
    const result = await searchOpenMedia({ provider, query, page })
    const context = {
      actorId: String(gate.user.id ?? ''),
      siteId,
      secret: loadConfig().payloadSecret,
    }
    return NextResponse.json(
      {
        provider: result.provider,
        page: result.page,
        results: result.results.map((item) => {
          const decision = openMediaImportDecision(item)
          return {
            provider: item.provider,
            providerId: item.providerId,
            title: item.title,
            creator: item.creator,
            license: item.license,
            thumbnailUrl: item.thumbnailUrl,
            importUnavailable: decision.reason ?? null,
            selection: decision.licenseType
              ? issueOpenMediaSelection(item, { provider, query, page: result.page }, context)
              : null,
          }
        }),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  const gate = await openLibraryContext(request)
  if ('response' in gate) return gate.response
  try {
    const body = (await readBoundedJson(request, 8192).catch(() => null)) as {
      siteId?: unknown
      selection?: unknown
    } | null
    if (typeof body?.siteId !== 'string' || !body.siteId)
      throw new OpenMediaError('A site is required.')
    const siteId = body.siteId
    const scope = { kind: 'site', siteId } as const
    // Check current permissions before refreshing the source or downloading.
    await assertMediaPermission(gate.payload, gate.user, scope, 'content.edit')
    const appConfig = loadConfig()
    const result = await resolveOpenMediaSelection(body.selection, {
      actorId: String(gate.user.id ?? ''),
      siteId,
      secret: appConfig.payloadSecret,
    })
    const asset = await importOpenMedia(gate.payload, appConfig, {
      result,
      user: gate.user,
      scope,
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
