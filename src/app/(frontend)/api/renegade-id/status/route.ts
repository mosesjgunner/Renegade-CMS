import config from '@payload-config'
import { getPayload } from 'payload'

import { getRenegadeIdEnrollmentStatus } from '@/modules/identity/renegade-id'

/**
 * RC4-12 #63 cross-install status check. Deliberately unauthenticated
 * and deliberately minimal — see getRenegadeIdEnrollmentStatus: the
 * subject is a public identifier from the assertion itself, and the
 * answer leaks nothing beyond { status, generation }, which is exactly
 * what a trusting install needs to refuse revoked enrollments live.
 */
export async function GET(request: Request) {
  const subject = new URL(request.url).searchParams.get('sub')
  if (!subject) return Response.json({ status: 'unknown', generation: null }, { status: 400 })
  const payload = await getPayload({ config })
  const status = await getRenegadeIdEnrollmentStatus(payload as never, subject)
  return Response.json(status, { headers: { 'cache-control': 'no-store' } })
}
