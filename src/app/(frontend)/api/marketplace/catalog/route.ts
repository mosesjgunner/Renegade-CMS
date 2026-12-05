/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { submitSignedCatalog } from '@/modules/marketplace/service'

/**
 * Signed catalog submission (RC4-10, #52). This is how a shop —
 * typically a self-hosted install — publishes its catalog into the
 * Market. There is no session and no shared secret: the RSA-SHA256
 * signature over the canonical catalog payload, verified against the
 * public key enrolled for the seller, is the credential. A rejected
 * submission changes no listing and is recorded with its reason.
 */
export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const input = (await request.json().catch(() => null)) as {
    sellerId?: string
    items?: unknown[]
    signature?: string
  } | null
  if (!input?.sellerId || !Array.isArray(input.items) || typeof input.signature !== 'string')
    return NextResponse.json(
      { error: 'A catalog submission needs sellerId, items and signature.' },
      { status: 400 },
    )
  try {
    const result = await submitSignedCatalog(payload as any, {
      sellerId: input.sellerId,
      items: input.items,
      signature: input.signature,
    })
    return NextResponse.json(result, { status: result.accepted ? 200 : 422 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Catalog submission failed.' },
      { status: 404 },
    )
  }
}
