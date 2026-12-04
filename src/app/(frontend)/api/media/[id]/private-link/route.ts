import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { mintPrivateMediaLink } from '@/modules/media/private-links'
import { MediaWorkflowError } from '@/modules/media/workflow'

export const runtime = 'nodejs'

/**
 * RC4-06 WS-2: mint a signed, expiring private-delivery URL for a media
 * asset. Same auth pattern as the sibling media routes: the session is
 * resolved with payload.auth and the service enforces the staff bar
 * (owner/administrator/staff + operator site access for the asset's
 * site). Returns { url, expiresAt } where url is /media/<id>?ml=<token>.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  try {
    if (!auth.user)
      return NextResponse.json({ error: 'Authentication is required.' }, { status: 401 })
    const { id } = await params
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const ttlSeconds =
      typeof body.ttlSeconds === 'number' && Number.isFinite(body.ttlSeconds)
        ? body.ttlSeconds
        : undefined
    const link = await mintPrivateMediaLink(payload, auth.user as never, {
      assetId: id,
      ttlSeconds,
    })
    return NextResponse.json({ url: link.url, expiresAt: link.expiresAt })
  } catch (error) {
    const status = error instanceof MediaWorkflowError ? error.status : 400
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Private link minting failed.' },
      { status },
    )
  }
}
