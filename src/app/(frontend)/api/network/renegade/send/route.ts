import config from '@payload-config'
import { getPayload } from 'payload'
import { listSyndicatedItems, sendSyndication } from '@/modules/network/renegade-link'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const STAFF_ROLES = ['owner', 'administrator', 'staff']

/**
 * RC4-12 (#70): production caller for Renegade-link syndication.
 * Staff-only (session auth via payload.auth, mirroring the admin API
 * routes). POST queues a durable delivery through sendSyndication —
 * the renegade-delivery background task performs the transport. GET
 * lists the syndicated items visible on one site (the read path).
 */
async function staffPayload(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !STAFF_ROLES.includes(String(auth.user.role))) return null
  return payload
}

export async function POST(request: Request) {
  const payload = await staffPayload(request)
  if (!payload) return Response.json({ error: 'Staff access required.' }, { status: 403 })
  try {
    const body = (await request.json()) as {
      linkId?: string
      kind?: 'item' | 'withdraw'
      item?: { id: string; kind: 'post'; title: string; body: string; sourceUrl?: string }
    }
    if (!body.linkId || !body.item)
      return Response.json({ error: 'linkId and item are required.' }, { status: 400 })
    const result = await sendSyndication(payload as never, {
      linkId: body.linkId,
      kind: body.kind === 'withdraw' ? 'withdraw' : 'item',
      item: body.item,
    })
    return Response.json(result, { status: 202 })
  } catch (error) {
    return Response.json({ error: String(error).slice(0, 300) }, { status: 400 })
  }
}

export async function GET(request: Request) {
  const payload = await staffPayload(request)
  if (!payload) return Response.json({ error: 'Staff access required.' }, { status: 403 })
  const siteId = new URL(request.url).searchParams.get('siteId')
  if (!siteId) return Response.json({ error: 'siteId is required.' }, { status: 400 })
  const items = await listSyndicatedItems(payload as never, siteId)
  return Response.json({ items })
}
