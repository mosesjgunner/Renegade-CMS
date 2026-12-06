import config from '@payload-config'
import { getPayload } from 'payload'

import { revokeSsoLink } from '@/modules/identity/enterprise-idp'
import {
  currentMember,
  readMemberSession,
  unlinkIdentity,
  verifyCsrf,
} from '@/modules/identity/member-identity'

export async function POST(request: Request) {
  if (!verifyCsrf(request.headers))
    return Response.json({ error: 'Missing or invalid CSRF token.' }, { status: 403 })
  const payload = await getPayload({ config })
  const memberId = await currentMember(payload as never, readMemberSession(request.headers))
  if (!memberId) return Response.json({ error: 'Authentication required.' }, { status: 401 })
  const body = (await request.json().catch(() => ({}))) as { identityId?: string }
  if (!body.identityId) return Response.json({ error: 'identityId is required.' }, { status: 400 })

  // RC4-12 #64: when the linked identity is an enterprise SSO connection
  // link (its providerKey is an IdP connection id), unlinking goes
  // through revokeSsoLink so the revocation carries SSO semantics —
  // later sign-ins for that (connection, sub) are refused, not silently
  // re-linked. All other identity kinds keep the existing path.
  const identity = await payload
    .findByID({
      collection: 'linked-identities' as never,
      id: body.identityId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (identity) {
    const doc = identity as unknown as Record<string, unknown>
    const owner =
      typeof doc.member === 'string' ? doc.member : String((doc.member as { id?: string })?.id)
    if (owner === memberId && typeof doc.providerKey === 'string') {
      const connection = await payload
        .findByID({
          collection: 'enterprise-idp-connections' as never,
          id: doc.providerKey,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      if (connection) {
        const revoked = await revokeSsoLink(
          payload as never,
          doc.providerKey,
          String(doc.externalSubject ?? ''),
        )
        if (revoked) return Response.json({ status: 'unlinked' })
      }
    }
  }

  const result = await unlinkIdentity(payload as never, memberId, body.identityId)
  if (!result.ok) {
    const messages: Record<string, string> = {
      last_recovery_method:
        'This is your last verified sign-in method. Add another before removing it.',
      not_found: 'Identity not found.',
    }
    return Response.json({ error: messages[result.reason] ?? 'Unable to unlink.' }, { status: 409 })
  }
  return Response.json({ status: 'unlinked' })
}
