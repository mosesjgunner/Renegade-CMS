import config from '@payload-config'
import { getPayload } from 'payload'

import {
  countUnusedMemberRecoveryCodes,
  currentMember,
  issueMemberRecoveryCodes,
  readMemberSession,
  verifyCsrf,
} from '@/modules/identity/member-identity'

/** Unused-code count for the signed-in member (settings page status). */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  if (!memberId) return Response.json({ error: 'Authentication required.' }, { status: 401 })
  const unused = await countUnusedMemberRecoveryCodes(payload as never, memberId)
  return Response.json({ unused })
}

/**
 * Issues a fresh set of single-use recovery codes for the signed-in member.
 * The plaintext codes are returned exactly once; issuing burns every
 * previous unused code (staff-kit semantics).
 */
export async function POST(request: Request) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Missing or invalid CSRF token.' }, { status: 403 })
  const payload = await getPayload({ config })
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  if (!memberId) return Response.json({ error: 'Authentication required.' }, { status: 401 })
  const { recoveryCodes } = await issueMemberRecoveryCodes(payload as never, memberId)
  return Response.json({ recoveryCodes, unused: recoveryCodes.length })
}
