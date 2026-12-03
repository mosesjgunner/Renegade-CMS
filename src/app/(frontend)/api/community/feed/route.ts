import config from '@payload-config'
import { getPayload } from 'payload'

import { getMemberFeed, getPlacedFeed } from '@/modules/community/feed'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * RC4-05: the community feed.
 * mode=member (default): the signed-in member's people, chronological.
 * mode=placed: the admin-placed public feed (anonymous-safe).
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })

  const mode = url.searchParams.get('mode') ?? 'member'
  const cursor = url.searchParams.get('cursor') ?? undefined
  try {
    if (mode === 'placed') {
      const page = await getPlacedFeed(payload, siteId, { cursor })
      return Response.json(page)
    }
    const actor = await resolveCommunityActor(payload, request.headers, siteId)
    if (actor.kind === 'anonymous' || !actor.memberId) {
      return Response.json({ error: 'Authentication required' }, { status: 401 })
    }
    const limit = Number(url.searchParams.get('limit') ?? 20)
    const page = await getMemberFeed(
      payload,
      { siteId, actor },
      { cursor, limit: Number.isFinite(limit) ? limit : 20 },
    )
    return Response.json(page)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to fetch feed' }, { status: 500 })
  }
}
