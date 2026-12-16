import config from '@payload-config'
import { getPayload } from 'payload'

import { communitySiteForHost } from '@/modules/community/site-scope'
import { currentMember, readMemberSession, verifyCsrf } from '@/modules/identity/member-identity'
import {
  createMemberInvite,
  listMemberInvites,
  revokeMemberInvite,
} from '@/modules/identity/member-invites'

/**
 * ACQ-01E — a member's own invite links (charter §8).
 *
 * Invites exist only because a member explicitly created one here;
 * there is no default tokenized link. Creation returns the raw
 * token exactly once (only its hash is stored) plus the shareable
 * `/invite/<token>` path on this site. Listing is aggregate-only —
 * visits and confirmed joins, never who visited or joined.
 * Revocation is immediate. These are invites, not affiliate links:
 * no points, no commission, nothing to earn.
 */
async function memberContext(request: Request) {
  const payload = await getPayload({ config })
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  if (!memberId)
    return { error: Response.json({ error: 'Authentication required.' }, { status: 401 }) }
  const siteId = await communitySiteForHost(payload, request.headers.get('host')).catch(() => null)
  if (!siteId)
    return { error: Response.json({ error: 'Community site unavailable.' }, { status: 404 }) }
  return { payload, memberId, siteId }
}

export async function GET(request: Request) {
  const context = await memberContext(request)
  if ('error' in context) return context.error
  const invites = await listMemberInvites(context.payload, context)
  return Response.json({ invites }, { headers: { 'cache-control': 'private, no-store' } })
}

export async function POST(request: Request) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Missing or invalid CSRF token.' }, { status: 403 })
  const context = await memberContext(request)
  if ('error' in context) return context.error
  const body = (await request.json().catch(() => ({}))) as {
    label?: string
    landingPath?: string
  }
  try {
    const { invite, token } = await createMemberInvite(context.payload, {
      ...context,
      label: typeof body.label === 'string' ? body.label : undefined,
      landingPath: typeof body.landingPath === 'string' ? body.landingPath : undefined,
    })
    return Response.json(
      { invite, invitePath: `/invite/${token}` },
      { status: 201, headers: { 'cache-control': 'private, no-store' } },
    )
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Invite could not be created.' },
      { status: 400 },
    )
  }
}

export async function DELETE(request: Request) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Missing or invalid CSRF token.' }, { status: 403 })
  const context = await memberContext(request)
  if ('error' in context) return context.error
  const body = (await request.json().catch(() => ({}))) as { inviteId?: string }
  if (!body.inviteId) return Response.json({ error: 'Invite not found.' }, { status: 404 })
  try {
    const invite = await revokeMemberInvite(context.payload, {
      ...context,
      inviteId: body.inviteId,
    })
    return Response.json({ invite }, { headers: { 'cache-control': 'private, no-store' } })
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Invite not found.' },
      { status: 404 },
    )
  }
}
