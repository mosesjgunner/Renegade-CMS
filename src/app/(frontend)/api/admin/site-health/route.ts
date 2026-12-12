import config from '@payload-config'
import { getPayload } from 'payload'

import { buildLaunchReport } from '@/modules/site-health/service'
import { resolveRedirectSite } from '@/modules/operations/redirect-site'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * SITE-03 CX-03 — the launch control center report for one site.
 * Staff-only, scoped to a site the operator is granted on. The report
 * joins the existing engines at read time; it writes nothing.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role)))
    return Response.json({ error: 'Staff access required.' }, { status: 403 })

  // Findings persist into the quality module's collections. When that
  // module is not enabled (lean floor), refuse cleanly like the
  // discovery audit route does.
  if (!payload.collections['quality-issues'])
    return Response.json(
      { error: 'The quality module is not enabled on this install.' },
      { status: 503 },
    )

  const siteId = await resolveRedirectSite(payload, user, request)
  if (!siteId) return Response.json({ error: 'Staff site access required.' }, { status: 403 })

  try {
    const report = await buildLaunchReport(payload, { siteId })
    return Response.json(report, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Launch report failed.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
