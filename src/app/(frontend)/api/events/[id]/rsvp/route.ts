import config from '@payload-config'
import { getPayload } from 'payload'

import {
  cancelRsvp,
  countRsvpsByStatus,
  EventRsvpError,
  listRsvps,
  registerRsvp,
} from '@/modules/events/rsvps'
import { currentMember, readMemberSession, verifyCsrf } from '@/modules/identity/member-identity'
import { isRegisteredCollection } from '@/modules/public/registered-collections'

/**
 * UX2-05 / V1-16 INV-02 roster leg: GET is the authorized operator
 * roster. It authenticates with the Payload operator session (not the
 * member session) and delegates the grant check to `listRsvps`, which
 * fails closed with 403 for anyone without operator access to the
 * event. Non-operators therefore get no roster data.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const payload = await getPayload({ config })
  if (!isRegisteredCollection(payload, 'events'))
    return Response.json({ error: 'Not found' }, { status: 404 })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user) return Response.json({ error: 'Sign-in required to view the roster' }, { status: 401 })
  try {
    const [rsvps, counts] = await Promise.all([
      listRsvps(payload, { eventId: id, user }),
      countRsvpsByStatus(payload, { eventId: id, user }),
    ])
    return Response.json({ rsvps, counts })
  } catch (error) {
    return fail(error, 'Failed to load the roster')
  }
}

/**
 * RC4-06 WS-5: event RSVP (#18). POST registers the signed-in member
 * for the event (confirmed, or waitlisted when capacity is full);
 * DELETE cancels their active registration and frees the seat.
 *
 * Fails closed with a 404 when the events module is off (the same
 * registration check the events pages/feeds use), and requires a
 * member session: RSVPs are member-only, so anonymous callers get a
 * 401, never a guest record.
 */
export const dynamic = 'force-dynamic'

async function memberIdFor(request: Request) {
  const payload = await getPayload({ config })
  if (!isRegisteredCollection(payload, 'events'))
    return { payload, memberId: null, moduleOff: true }
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  return { payload, memberId, moduleOff: false }
}

const fail = (error: unknown, fallback: string) =>
  error instanceof EventRsvpError
    ? Response.json({ error: error.message, code: error.code }, { status: error.status })
    : Response.json({ error: fallback }, { status: 500 })

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Invalid CSRF token' }, { status: 403 })
  const { id } = await params
  const { payload, memberId, moduleOff } = await memberIdFor(request)
  if (moduleOff) return Response.json({ error: 'Not found' }, { status: 404 })
  if (!memberId) return Response.json({ error: 'Sign-in required to RSVP' }, { status: 401 })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  try {
    const rsvp = await registerRsvp(payload, {
      eventId: id,
      memberId,
      ...(typeof body.idempotencyKey === 'string' ? { idempotencyKey: body.idempotencyKey } : {}),
    })
    return Response.json({ rsvp })
  } catch (error) {
    return fail(error, 'Failed to register RSVP')
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Invalid CSRF token' }, { status: 403 })
  const { id } = await params
  const { payload, memberId, moduleOff } = await memberIdFor(request)
  if (moduleOff) return Response.json({ error: 'Not found' }, { status: 404 })
  if (!memberId)
    return Response.json({ error: 'Sign-in required to cancel an RSVP' }, { status: 401 })
  try {
    const result = await cancelRsvp(payload, { eventId: id, memberId })
    return Response.json(result)
  } catch (error) {
    return fail(error, 'Failed to cancel RSVP')
  }
}
