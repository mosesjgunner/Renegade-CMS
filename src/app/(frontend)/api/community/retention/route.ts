import config from '@payload-config'
import { getPayload } from 'payload'

import { purgeExpiredCommunityRecords } from '@/modules/community/retention'
import { CommunityError, resolveCommunityActor } from '@/modules/community/service'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * RC4-05: staff-triggered physical purge of expired community
 * records (ledger #68 community leg). Holds are never purged.
 */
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
  if (actor.kind === 'anonymous') {
    return Response.json({ error: 'Authentication required' }, { status: 401 })
  }
  try {
    const result = await purgeExpiredCommunityRecords(
      payload,
      { siteId, actor },
      { dryRun: body.dryRun === true },
    )
    return Response.json(result)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to run retention purge' }, { status: 500 })
  }
}
