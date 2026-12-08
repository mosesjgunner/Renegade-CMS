import config from '@payload-config'
import { getPayload } from 'payload'
import { csrfCookie, issueCsrfToken, MEMBER_CSRF_COOKIE } from '@/modules/identity/member-identity'
import { publicSiteForHost } from '@/modules/public/site-scope'
import { postingStandingDecision } from '@/modules/community/site-standing'
import { resolveCommunityActor } from '@/modules/community/service'

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const siteId = await publicSiteForHost(payload, request.headers.get('host'))
  if (!siteId) return Response.json({ error: 'Publication site is unavailable.' }, { status: 404 })
  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (!actor.isModerator && !actor.isStaff)
    return Response.json({ error: 'Site moderation grant required.' }, { status: 403 })
  const staff = (await payload.auth({ headers: request.headers }).catch(() => null))?.user
  const site = staff
    ? await payload
        .findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: false, user: staff })
        .catch(() => null)
    : null
  const headers = new Headers({ 'cache-control': 'private, no-store' })
  const existingCsrf = request.headers
    .get('cookie')
    ?.split(';')
    .some((part) => part.trim().startsWith(`${MEMBER_CSRF_COOKIE}=`))
  if (!existingCsrf)
    headers.append(
      'set-cookie',
      csrfCookie(issueCsrfToken(), new URL(request.url).protocol === 'https:'),
    )
  return Response.json(
    {
      siteId,
      siteName: site?.name ?? null,
      standingEnforced: postingStandingDecision(false).enforcementEnabled,
    },
    { headers },
  )
}
