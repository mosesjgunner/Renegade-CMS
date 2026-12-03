import config from '@payload-config'
import { getPayload } from 'payload'

import {
  listBookmarks,
  toggleBookmark,
  type BookmarkTargetType,
} from '@/modules/community/bookmarks'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { publicSiteForHost } from '@/modules/public/site-scope'

/** RC4-05: bookmarks — a member's private saved list. */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (actor.kind === 'anonymous' || !actor.memberId) {
    return Response.json({ error: 'Authentication required' }, { status: 401 })
  }
  try {
    const page = Number(url.searchParams.get('page') ?? 1)
    const result = await listBookmarks(
      payload,
      { siteId, actor },
      { page: Number.isFinite(page) ? page : 1 },
    )
    return Response.json(result)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to fetch bookmarks' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  if (!verifyCsrf(request.headers)) {
    return Response.json({ error: 'Invalid CSRF token' }, { status: 403 })
  }
  const payload = await getPayload({ config })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const siteId = String(body.siteId ?? request.headers.get('x-site-id') ?? 'default')
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (actor.kind === 'anonymous' || !actor.memberId) {
    return Response.json({ error: 'Sign-in required to bookmark' }, { status: 401 })
  }
  try {
    const result = await toggleBookmark(
      payload,
      { siteId, actor },
      {
        targetType: String(body.targetType ?? 'post') as BookmarkTargetType,
        targetId: String(body.targetId ?? ''),
      },
    )
    return Response.json(result)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to toggle bookmark' }, { status: 500 })
  }
}
