/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { listOwnProduct, setListingStatus, relId } from '@/modules/marketplace/service'

/**
 * Market listing administration (RC4-10, #52): a seller lists its own
 * published product; an operator can take a listing down (with the
 * reason recorded on the listing) or restore it. Every action is
 * scoped to the operator's site grant — acting on another shop's
 * listing is denied.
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
    if (input.action === 'list-product') {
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
      const listing = await listOwnProduct(db, {
        sellerId: String(seller.id),
        productId: String(input.productId ?? ''),
      })
      return NextResponse.json({ listing })
    }
    if (input.action === 'takedown' || input.action === 'delist' || input.action === 'restore') {
      const listing = await db.findByID({
        collection: 'market-listings',
        id: String(input.listingId ?? ''),
        depth: 0,
        overrideAccess: true,
      })
      if (!listing) return NextResponse.json({ error: 'Listing not found.' }, { status: 404 })
      if (!canOperate(relId(listing.site)))
        return NextResponse.json(
          { error: 'Forbidden. Object belongs to another site.' },
          { status: 403 },
        )
      const updated = await setListingStatus(db, {
        listingId: String(listing.id),
        status:
          input.action === 'takedown'
            ? 'taken-down'
            : input.action === 'delist'
              ? 'delisted'
              : 'listed',
        reason: typeof input.reason === 'string' ? input.reason : undefined,
      })
      return NextResponse.json({ listing: updated })
    }
    return NextResponse.json({ error: 'Invalid listing action.' }, { status: 400 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Listing action failed.' },
      { status: 400 },
    )
  }
}
