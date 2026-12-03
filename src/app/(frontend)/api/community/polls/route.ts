import config from '@payload-config'
import { getPayload } from 'payload'

import { createPoll, getPollForPost, getPollView } from '@/modules/community/polls'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { publicSiteForHost } from '@/modules/public/site-scope'

/** RC4-05: native polls on discussion posts. */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  try {
    const pollId = url.searchParams.get('pollId')
    const postId = url.searchParams.get('postId')
    if (pollId) {
      return Response.json(await getPollView(payload, { pollId, viewerMemberId: actor.memberId }))
    }
    if (postId) {
      const poll = await getPollForPost(payload, { postId, viewerMemberId: actor.memberId })
      return Response.json({ poll })
    }
    return Response.json({ error: 'pollId or postId is required' }, { status: 400 })
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to fetch poll' }, { status: 500 })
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
    return Response.json({ error: 'Sign-in required to create a poll' }, { status: 401 })
  }
  try {
    const poll = await createPoll(
      payload,
      { siteId, actor },
      {
        postId: String(body.postId ?? ''),
        question: String(body.question ?? ''),
        options: Array.isArray(body.options) ? body.options.map((o) => String(o)) : [],
        closesAt: body.closesAt ? String(body.closesAt) : null,
      },
    )
    return Response.json(poll, { status: 201 })
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to create poll' }, { status: 500 })
  }
}
