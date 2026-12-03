import config from '@payload-config'
import { getPayload } from 'payload'

import { closePoll } from '@/modules/community/polls'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { publicSiteForHost } from '@/modules/public/site-scope'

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
    return Response.json({ error: 'Sign-in required to close a poll' }, { status: 401 })
  }
  try {
    const poll = await closePoll(payload, { siteId, actor }, { pollId: String(body.pollId ?? '') })
    return Response.json(poll)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to close poll' }, { status: 500 })
  }
}
