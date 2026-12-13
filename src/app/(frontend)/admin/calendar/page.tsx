import { cookies, headers } from 'next/headers'
import { getPayload } from 'payload'
import config from '@payload-config'

import { CalendarCenter } from '@/modules/admin/CalendarCenter'
import type { CalendarProjection } from '@/modules/calendar/contracts'
import { listUnifiedCalendar } from '@/modules/calendar/service'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Calendar' }

export default async function AdminCalendarPage() {
  // The operator layout above this page has already gated the route to
  // staff roles. This page resolves the same active-site context the
  // layout indicator names — the cookie's site when still authorized,
  // else the first authorized site — and hands the Calendar Center the
  // unified readback for that site: scheduled publish jobs, coordinated
  // releases, social queue items, scheduled newsletters, and theater
  // events, projected by the calendar service. A failure here must
  // never break the page itself; the center renders its empty state.
  let entries: CalendarProjection[] = []
  let canRescheduleArticles = false
  try {
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: await headers() })
    if (user) {
      canRescheduleArticles = ['owner', 'administrator'].includes(String(user.role))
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
          entries = await listUnifiedCalendar(payload, { siteId: String(active.id) })
        }
      }
    }
  } catch {
    entries = []
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <p className="mb-4 text-xs text-stone-600 dark:text-stone-400">
        Renegade CMoS Workflow Pass FLOW-03
      </p>
      <CalendarCenter initialEntries={entries} canRescheduleArticles={canRescheduleArticles} />
    </div>
  )
}
