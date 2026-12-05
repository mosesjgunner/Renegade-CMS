/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { enrollSeller, setSellerStatus, relId } from '@/modules/marketplace/service'

/**
 * Market seller administration (RC4-10, #52): enrollment and
 * suspension. Operator-grant scoped — an operator can only enroll or
 * suspend a seller for a site inside their grant; cross-site attempts
 * are denied, in the RC4-01 pattern.
 */
export async function POST(request: Request) {
  if (request.headers.get('origin') !== new URL(request.url).origin)
    return NextResponse.json({ error: 'Invalid origin.' }, { status: 403 })
  const payload = await getPayload({ config })
  const db: any = payload
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized) return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
  const input = (await request.json().catch(() => null)) as Record<string, any> | null
  if (!input) return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  const canOperate = (siteId: string) =>
    grant.isGlobalOwner || grant.authorizedSiteIds.includes(siteId)

  try {
    if (input.action === 'enroll') {
      const siteId = String(input.siteId ?? '')
      if (!siteId || !canOperate(siteId))
        return NextResponse.json(
          { error: 'Forbidden. Site is outside your grant.' },
          { status: 403 },
        )
      const seller = await enrollSeller(db, {
        siteId,
        displayName: String(input.displayName ?? ''),
        hostingMode: input.hostingMode === 'self-hosted' ? 'self-hosted' : 'hosted',
        stockingModes: Array.isArray(input.stockingModes) ? input.stockingModes : [],
        city: input.city,
        region: input.region,
        country: input.country,
        latitude: typeof input.latitude === 'number' ? input.latitude : undefined,
        longitude: typeof input.longitude === 'number' ? input.longitude : undefined,
        catalogKeyId: input.catalogKeyId,
        catalogPublicKeyPem: input.catalogPublicKeyPem,
        activate: input.activate !== false,
      })
      return NextResponse.json({ seller })
    }
    if (input.action === 'suspend' || input.action === 'activate') {
      const seller = await db.findByID({
        collection: 'market-sellers',
        id: String(input.sellerId ?? ''),
        depth: 0,
        overrideAccess: true,
      })
      if (!seller) return NextResponse.json({ error: 'Seller not found.' }, { status: 404 })
      if (!canOperate(relId(seller.site)))
        return NextResponse.json(
          { error: 'Forbidden. Object belongs to another site.' },
          { status: 403 },
        )
      const updated = await setSellerStatus(db, {
        sellerId: String(seller.id),
        status: input.action === 'suspend' ? 'suspended' : 'active',
        reason: typeof input.reason === 'string' ? input.reason : undefined,
      })
      return NextResponse.json({ seller: updated })
    }
    return NextResponse.json({ error: 'Invalid seller action.' }, { status: 400 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Seller action failed.' },
      { status: 400 },
    )
  }
}
