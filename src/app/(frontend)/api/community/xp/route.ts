import config from '@payload-config'
import { getPayload } from 'payload'

import { assertCommunityFeature } from '@/modules/community/features'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { getMemberXpSummary } from '@/modules/community/xp'
import { publicSiteForHost } from '@/modules/public/site-scope'

/** RC4-05: a member's XP summary (points, level, badges). */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  try {
    await assertCommunityFeature(payload, siteId, 'xp')
    const actor = await resolveCommunityActor(payload, request.headers, siteId)
    const memberId = url.searchParams.get('memberId') ?? actor.memberId
    if (!memberId) return Response.json({ error: 'memberId is required' }, { status: 400 })
    const summary = await getMemberXpSummary(payload, siteId, memberId)
    return Response.json(summary)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to fetch XP summary' }, { status: 500 })
  }
}
