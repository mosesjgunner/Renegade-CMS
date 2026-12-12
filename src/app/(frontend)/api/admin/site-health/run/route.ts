import config from '@payload-config'
import { getPayload } from 'payload'

import { buildLaunchReport, runLaunchPreflight } from '@/modules/site-health/service'
import { resolveRedirectSite } from '@/modules/operations/redirect-site'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * SITE-03 CX-03 — run the launch preflight for one site. Persists the
 * launch-owned rules' findings through the quality store (its sweep
 * resolves findings that no longer reproduce) and returns the fresh
 * report. The rendered crawl stays behind the discovery audit route;
 * this run performs no crawling.
 */
export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role)))
    return Response.json({ error: 'Staff access required.' }, { status: 403 })

  if (!payload.collections['quality-issues'])
    return Response.json(
      { error: 'The quality module is not enabled on this install.' },
      { status: 503 },
    )

  const siteId = await resolveRedirectSite(payload, user, request)
  if (!siteId) return Response.json({ error: 'Staff site access required.' }, { status: 403 })

  try {
    const preflight = await runLaunchPreflight(payload, { siteId })
    const report = await buildLaunchReport(payload, { siteId })
    return Response.json(
      { preflight, report },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Launch preflight failed.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
