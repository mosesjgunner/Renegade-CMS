import config from '@payload-config'
import { getPayload } from 'payload'

import {
  getCommunityFeatures,
  getFeedPlacement,
  setCommunityFeatures,
  setFeedPlacement,
  type CommunityFeatures,
  type FeedPlacement,
} from '@/modules/community/features'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { publicSiteForHost } from '@/modules/public/site-scope'

/** RC4-05: per-site community feature switches + feed placement. */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  const [features, placement] = await Promise.all([
    getCommunityFeatures(payload, siteId),
    getFeedPlacement(payload, siteId),
  ])
  return Response.json({ features, placement })
}

export async function PUT(request: Request) {
  if (!verifyCsrf(request.headers)) {
    return Response.json({ error: 'Invalid CSRF token' }, { status: 403 })
  }
  const payload = await getPayload({ config })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const siteId = String(body.siteId ?? request.headers.get('x-site-id') ?? 'default')
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (actor.kind === 'anonymous') {
    return Response.json({ error: 'Authentication required' }, { status: 401 })
  }
  try {
    const context = { siteId, actor }
    const features = body.features
      ? await setCommunityFeatures(payload, context, body.features as Partial<CommunityFeatures>)
      : await getCommunityFeatures(payload, siteId)
    const placement = body.placement
      ? await setFeedPlacement(payload, context, body.placement as Partial<FeedPlacement>)
      : await getFeedPlacement(payload, siteId)
    return Response.json({ features, placement })
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to update feature settings' }, { status: 500 })
  }
}
