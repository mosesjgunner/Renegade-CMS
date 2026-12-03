import config from '@payload-config'
import { getPayload } from 'payload'
import { verifyCsrf } from '@/modules/identity/member-identity'

import { getReactionSummary, getSiteReactionSet } from '@/modules/community/reactions'
import {
  resolveCommunityActor,
  toggleCommunityReaction,
  CommunityError,
} from '@/modules/community/service'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * RC4-05: reaction summaries for a batch of targets, in the site's
 * configured reaction set order. Powers the picker UI.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  const targetType = (url.searchParams.get('targetType') ?? 'post') as
    | 'post'
    | 'discussion'
    | 'content'
    | 'message'
  const targetIds = (url.searchParams.get('targetIds') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 50)
  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  try {
    const set = await getSiteReactionSet(payload, siteId)
    const targets: Record<string, unknown> = {}
    for (const targetId of targetIds) {
      targets[targetId] = await getReactionSummary(payload, {
        siteId,
        targetType,
        targetId,
        viewerMemberId: actor.memberId,
      })
    }
    return Response.json({ set, targets })
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to fetch reactions' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  if (!verifyCsrf(request.headers)) {
    return Response.json({ error: 'Invalid CSRF token' }, { status: 403 })
  }
  const payload = await getPayload({ config })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const siteId = String(body.siteId ?? '')
  const targetType = (body.targetType as 'post') ?? 'post'
  const targetId = String(body.targetId ?? '')
  const emoji = String(body.emoji ?? 'like')

  if (!siteId || !targetId) {
    return Response.json({ error: 'siteId and targetId are required' }, { status: 400 })
  }

  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (actor.kind === 'anonymous' || !actor.memberId) {
    return Response.json({ error: 'Sign-in required to react' }, { status: 401 })
  }

  try {
    const result = await toggleCommunityReaction(
      payload,
      {
        siteId,
        memberId: actor.memberId,
        targetType,
        targetId,
        emoji,
      },
      { siteId, actor },
    )
    return Response.json(result)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to toggle reaction' }, { status: 500 })
  }
}
