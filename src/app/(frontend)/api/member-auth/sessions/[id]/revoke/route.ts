import config from '@payload-config'
import { getPayload } from 'payload'

import {
  currentMember,
  readMemberSession,
  revokeMemberSessionById,
  verifyCsrf,
} from '@/modules/identity/member-identity'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Missing or invalid CSRF token.' }, { status: 403 })
  const { id } = await params
  const payload = await getPayload({ config })
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  if (!memberId) return Response.json({ error: 'Authentication required.' }, { status: 401 })
  // UXF-060: the service throws Payload's NotFound for a missing
  // session id instead of returning false, so without this mapping a
  // nonexistent id produced a 500 while another member's session id
  // produced the intended 404 — a distinguishable response. Map the
  // not-found error onto the same 404 body so a foreign id and a
  // nonexistent id read identically.
  let revoked = false
  try {
    revoked = await revokeMemberSessionById(payload as never, memberId, id)
  } catch (error) {
    const candidate = error as { name?: string; status?: number }
    if (candidate?.name !== 'NotFound' && candidate?.status !== 404) throw error
  }
  if (!revoked) return Response.json({ error: 'Session not found.' }, { status: 404 })
  return Response.json({ status: 'revoked' })
}
