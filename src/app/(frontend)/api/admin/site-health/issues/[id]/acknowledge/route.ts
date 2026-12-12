import config from '@payload-config'
import { getPayload } from 'payload'

import { acknowledgeLaunchFinding } from '@/modules/site-health/service'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * SITE-03 CX-03 — acknowledge one advisory finding from the launch
 * center. Delegates to the quality service: a reason is always
 * required, waivers additionally require the site owner and a future
 * expiry, and publication_blocking findings are refused by the
 * quality contract itself — there is no path here around that rule.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role)))
    return Response.json({ error: 'Staff access required.' }, { status: 403 })

  if (!payload.collections['quality-issues'])
    return Response.json(
      { error: 'The quality module is not enabled on this install.' },
      { status: 503 },
    )

  const { id } = await params
  const issue = (await payload
    .findByID({ collection: 'quality-issues', id, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as Record<string, unknown> | null
  if (!issue) return Response.json({ error: 'Finding not found.' }, { status: 404 })

  const siteId =
    typeof issue.site === 'string'
      ? issue.site
      : String((issue.site as { id?: unknown } | undefined)?.id ?? '')
  if (!siteId || !(await checkOperatorSiteAccess(payload, user, siteId)))
    return Response.json({ error: 'Staff site access required.' }, { status: 403 })

  const body = (await request.json().catch(() => ({}))) as {
    mode?: unknown
    reason?: unknown
    expiresAt?: unknown
  }
  const mode = body.mode === 'waive' ? 'waive' : 'ignore'
  const reason = typeof body.reason === 'string' ? body.reason : ''
  const expiresAt = typeof body.expiresAt === 'string' ? body.expiresAt : undefined

  try {
    await acknowledgeLaunchFinding(payload, {
      issueId: id,
      actorId: String(user.id),
      actorRole: String(user.role) === 'owner' ? 'owner' : 'staff',
      mode,
      reason,
      ...(expiresAt ? { expiresAt } : {}),
    })
    return Response.json(
      { acknowledged: true },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Acknowledge failed.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
