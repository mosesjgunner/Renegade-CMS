import config from '@payload-config'
import { getPayload } from 'payload'
import { revokePeerLink } from '@/modules/network/renegade-link'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const STAFF_ROLES = ['owner', 'administrator', 'staff']

/**
 * RC4-12 (#70): staff-only production caller for link revocation.
 * Revoking applies locally and immediately: the link stops accepting
 * deliveries and every item it delivered is withdrawn.
 */
export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !STAFF_ROLES.includes(String(auth.user.role)))
    return Response.json({ error: 'Staff access required.' }, { status: 403 })
  try {
    const body = (await request.json()) as { linkId?: string }
    if (!body.linkId) return Response.json({ error: 'linkId is required.' }, { status: 400 })
    const { withdrawnCount } = await revokePeerLink(payload as never, body.linkId)
    return Response.json({ revoked: true, withdrawnCount })
  } catch (error) {
    return Response.json({ error: String(error).slice(0, 300) }, { status: 400 })
  }
}
