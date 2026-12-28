import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

import {
  ActiveSiteIndicator,
  ActiveSiteResolutionNotice,
} from '@/modules/admin/ActiveSiteIndicator'
import { OperatorNav } from '@/modules/admin/OperatorNav'
import { STAFF_SESSION_COOKIE_NAME, signInRequiredUrl } from '@/modules/identity/sign-in-return'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { parseEnabledModules } from '@/modules/module-registry'
import { normalizeSiteVisibility } from '@/modules/public/site-visibility'

export default async function OperatorLayout({ children }: { children: React.ReactNode }) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) {
    // UXF-047 session-expiry contract: a present-but-rejected staff
    // session cookie means an expired session, so send the operator to
    // the login page's sign-in-again notice with a validated return
    // path; a request with no session cookie is a first visit and gets
    // the plain login page.
    const hadSessionCookie = Boolean((await cookies()).get(STAFF_SESSION_COOKIE_NAME)?.value)
    redirect(hadSessionCookie ? signInRequiredUrl('/admin') : '/login')
  }

  // Shared site context (UXI-07): every frontend admin surface names
  // the site it acts on. Resolution mirrors /api/admin/active-site —
  // the cookie's site when still authorized, else the first authorized
  // site. A failure here must never break the admin pages themselves,
  // but it must be VISIBLE (UX2F-001): the shell renders a plain-language
  // notice that the active site could not be resolved instead of
  // silently showing no indicator at all.
  let siteName: string | null = null
  let siteResolutionFailed = false
  let siteVisibility: 'public' | 'coming-soon' | 'private' | undefined
  try {
    const grant = await resolveOperatorGrantContext(payload, user)
    if (grant.authorized) {
      const sites = await payload.find({
        collection: 'sites',
        where: grant.isGlobalOwner ? undefined : { id: { in: grant.authorizedSiteIds } },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
      const cookieSiteId = (await cookies()).get('renegade-active-site')?.value
      const active = sites.docs.find((site) => String(site.id) === cookieSiteId) ?? sites.docs[0]
      if (active) {
        siteName = String((active as { name?: unknown }).name ?? 'Untitled site')
        siteVisibility = normalizeSiteVisibility((active as { visibility?: unknown }).visibility)
      }
    }
  } catch {
    siteName = null
    siteResolutionFailed = true
  }

  return (
    <>
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-6 lg:px-8">
        {siteName ? (
          <ActiveSiteIndicator siteName={siteName} visibility={siteVisibility} />
        ) : siteResolutionFailed ? (
          <ActiveSiteResolutionNotice />
        ) : (
          <span />
        )}
        <OperatorNav
          showAppBuilder={
            parseEnabledModules(process.env.RENEGADE_MODULES).has('app-builder') &&
            ['owner', 'administrator'].includes(String(user.role))
          }
          showInterviews={
            Boolean(payload.collections.interviews) &&
            ['owner', 'administrator'].includes(String(user.role))
          }
        />
      </div>
      {children}
    </>
  )
}
